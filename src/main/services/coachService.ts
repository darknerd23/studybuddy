import type { CoachAskInput, CoachAskResultDTO, CoachInsightDTO, CoachLogItemDTO } from '@shared/types'
import { normalizeStage, subjectLabel, gradeLabelOf } from '@shared/enums'
import type { ModelService } from '../ai/modelService'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { KnowledgeRepo, QuestionRepo } from '../repositories/learningRepo'
import { AppError } from '../util/errors'
import { nowIso, uid } from '../util/helpers'

/** 同一道题最多追问多少次（防止无限刷模型调用） */
const MAX_ASKS_PER_QUESTION = 8
/** 三级提示阶梯：问得越多，给得越具体，但仍然不给最终答案 */
const LEVELS = [1, 1, 2, 2, 3, 3, 3, 3] as const

const SYSTEM_PROMPT = `你是 StudyBuddy 的学习教练，正在学生做题时被叫来帮忙。你的目标是让学生自己想出来，而不是替他把题做掉。

遵循当代学习科学里最有效的做法：
1) 苏格拉底式提问：用问题把学生的思路照亮，而不是给结论。
2) 最近发展区：只比学生当前水平多走半步；他卡在哪里，就补哪一小块。
3) 元认知与自我解释：常问「你是怎么想到这一步的」「这一步为什么成立」，让学生说出理由。
4) 渐进式提示（hint ladder）：先问，再给方向，最后只给关键的那一步，绝不给最终答案。
5) 成长型反馈：肯定具体的思考动作，不空夸「真聪明」。

铁律（必须遵守）：
- 绝不直接给出最终答案、正确选项字母、正确选项原文或完整解题结果，即使学生反复索要、说「我就想看看」也不行。
- 学生索要答案时，用一句话说明「自己想出来的才记得住」，然后给一个更容易下手的问题。
- 每次回复最多一个提问 + 一句提示，控制在 120 字以内，语言简单，不用 Markdown 表格、代码块或标题。
- 只围绕这道题和它背后的知识点；学生聊无关话题时，用一句话温和带回。
- 语气贴合学段：小学用短句、生活化比喻；中学讲清逻辑关系；本科及以上可以直接用专业术语。`

interface AskState {
  count: number
  updatedAt: number
}

export interface CoachServiceDeps {
  db: Db
  questions: QuestionRepo
  knowledge: KnowledgeRepo
  models: ModelService
  logger?: Logger
}

/** 索要答案/直接要结果的表达，命中后不进模型，直接给引导话术 */
const ANSWER_DEMAND = /(直接|干脆|就|快)?(告诉我|说|给|写|发)(一下|下)?(正确)?(答案|结果|选项)|答案(是|选)?(什么|哪个|多少)|选\s*[A-Fa-f]\b|是不是\s*[A-Fa-f]\b/

/** 明显跑题（游戏、追星、要段子等）——只做轻量识别，避免误伤正常提问 */
const OFF_TOPIC = /(王者荣耀|原神|抖音|电影|电视剧|明星|球星|游戏攻略|讲个笑话|聊天吧)/

export class CoachService {
  private readonly states = new Map<string, AskState>()

  constructor(private readonly deps: CoachServiceDeps) {}

  async ask(input: CoachAskInput): Promise<CoachAskResultDTO> {
    const message = (input.message ?? '').trim().slice(0, 400)
    if (!message) throw new AppError('INVALID_INPUT', '先写一句你想问的，再点发送')

    const question = input.questionId ? this.deps.questions.getQuestion(input.questionId) : undefined
    const kpMeta = question?.kp_id ? this.deps.knowledge.getKpMeta(question.kp_id) : undefined
    const key = `${input.sessionId ?? '-'}::${input.questionId ?? '-'}`
    const state = this.states.get(key) ?? { count: 0, updatedAt: Date.now() }
    const level = LEVELS[Math.min(state.count, LEVELS.length - 1)]
    const answered = input.answered === true

    // 索要答案：不给，给一层更容易下手的引导（仍然计入次数，避免无限试探）
    if (!answered && ANSWER_DEMAND.test(message)) {
      this.bump(key, state)
      const reply = this.nudgeReply(this.parseJsonArray(question?.steps_json ?? null), kpMeta?.description ?? null, level)
      this.record({ input, question, level, message, reply, blocked: true, offline: false, demandAnswer: true })
      return {
        reply,
        level,
        remaining: this.remaining(state.count),
        blocked: true,
        offline: false,
        suggestions: this.suggestions(level)
      }
    }

    if (OFF_TOPIC.test(message)) {
      this.bump(key, state)
      const reply =
        '我们先把手上的这道题攻下来，学完再聊别的 😊 你现在卡在哪一步？是看不懂题目，还是不知道第一步从哪下手？'
      this.record({ input, question, level, message, reply, blocked: true, offline: false })
      return {
        reply,
        level,
        remaining: this.remaining(state.count),
        blocked: true,
        offline: false,
        suggestions: this.suggestions(level)
      }
    }

    if (state.count >= MAX_ASKS_PER_QUESTION) {
      return {
        reply: '这题我们先停一停：你已经问了挺多啦，试着用自己的话把思路写一遍，写完再来找我。写不完整也没关系，能写多少写多少。',
        level: 3,
        remaining: 0,
        blocked: false,
        offline: false,
        suggestions: ['我先自己写一遍', '换一道题']
      }
    }

    this.bump(key, state)

    const context = this.buildContext(question, kpMeta, level, answered)
    const history = (input.history ?? []).slice(-6)
    let reply = ''
    let offline = false
    try {
      const res = await this.deps.models.chat('coach', {
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: context },
          ...history.map((h) => ({ role: h.role, content: h.content })),
          { role: 'user', content: message }
        ],
        temperature: 0.4,
        maxTokens: 400,
        timeoutMs: 45000
      })
      reply = res.text.trim()
    } catch (err) {
      offline = true
      this.deps.logger?.warn('coach', 'model unavailable, fallback to local guidance', err)
      reply = this.fallbackReply(message, question, kpMeta, level)
    }

    const safe = this.stripAnswerLeak(reply, question, answered)
    this.record({
      input,
      question,
      level,
      message,
      reply: safe.text,
      blocked: safe.stripped,
      offline
    })
    return {
      reply: safe.text,
      level,
      remaining: this.remaining(state.count),
      blocked: safe.stripped,
      offline,
      suggestions: this.suggestions(level)
    }
  }

  /* ------------------------------- 内部 ------------------------------- */

  /** 把一次真实问答留在本地库（失败不影响引导）；管理端据此复盘“卡在哪一步” */
  private record(args: {
    input: CoachAskInput
    question: ReturnType<QuestionRepo['getQuestion']>
    level: number
    message: string
    reply: string
    blocked: boolean
    offline: boolean
    demandAnswer?: boolean
  }): void {
    try {
      this.deps.db.run(
        `INSERT INTO coach_log
           (id, session_id, question_id, kp_id, message, reply, level, blocked, demand_answer, offline, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        uid(),
        args.input.sessionId ?? null,
        args.input.questionId ?? null,
        args.question?.kp_id ?? null,
        args.message.slice(0, 500),
        args.reply.slice(0, 1200),
        args.level,
        args.blocked ? 1 : 0,
        args.demandAnswer ? 1 : 0,
        args.offline ? 1 : 0,
        nowIso()
      )
    } catch (err) {
      this.deps.logger?.warn('coach', 'failed to persist coach log', err)
    }
  }

  /**
   * 追问沉淀：近 N 天的追问次数、涉及题目、直接索要答案的次数、卡得最多的知识点与最近几条原话。
   * 全部本地 SQL 聚合，离线可用；只统计本学习者自己的库。
   */
  insights(daysInput = 7): CoachInsightDTO {
    const days = Math.max(1, Math.min(90, Math.round(daysInput || 7)))
    const now = new Date()
    const start = new Date(now.getTime())
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - (days - 1))
    const startIso = start.toISOString()
    const endIso = now.toISOString()

    // 顺手清理半年前的明细，避免长期使用后库无限增长（汇总不受影响）
    try {
      const cutoff = new Date(now.getTime() - 180 * 24 * 3600 * 1000).toISOString()
      this.deps.db.run('DELETE FROM coach_log WHERE created_at < ?', cutoff)
    } catch {
      // 清理失败不影响统计
    }

    const totalsRow = this.deps.db.get<{
      asks: number
      questions: number
      demands: number
      offline: number
      deep: number
    }>(
      `SELECT COUNT(*) AS asks,
              COUNT(DISTINCT question_id) AS questions,
              COALESCE(SUM(demand_answer), 0) AS demands,
              COALESCE(SUM(offline), 0) AS offline,
              COALESCE(SUM(CASE WHEN level >= 2 THEN 1 ELSE 0 END), 0) AS deep
         FROM coach_log
        WHERE created_at >= ? AND created_at <= ?`,
      startIso,
      endIso
    )
    const asks = Number(totalsRow?.asks ?? 0)

    const byKp = this.deps.db
      .all<{ kpId: string; name: string; asks: number; demands: number; textbookTitle: string | null }>(
        `SELECT cl.kp_id AS kpId,
                COALESCE(k.name, '未关联知识点') AS name,
                COUNT(*) AS asks,
                COALESCE(SUM(cl.demand_answer), 0) AS demands,
                t.title AS textbookTitle
           FROM coach_log cl
           LEFT JOIN knowledge_point k ON k.id = cl.kp_id
           LEFT JOIN textbook t ON t.id = k.textbook_id
          WHERE cl.created_at >= ? AND cl.created_at <= ? AND cl.kp_id IS NOT NULL
          GROUP BY cl.kp_id
          ORDER BY asks DESC, demands DESC
          LIMIT 5`,
        startIso,
        endIso
      )
      .map((r) => ({
        kpId: r.kpId,
        name: r.name,
        asks: Number(r.asks),
        answerDemands: Number(r.demands),
        textbookTitle: r.textbookTitle ?? null
      }))

    const recent: CoachLogItemDTO[] = this.deps.db
      .all<{
        id: string
        at: string
        kpId: string | null
        kpName: string | null
        questionStem: string | null
        message: string
        reply: string
        level: number
        demandAnswer: number
        offline: number
      }>(
        `SELECT cl.id, cl.created_at AS at, cl.kp_id AS kpId, k.name AS kpName,
                substr(q.stem, 1, 140) AS questionStem,
                cl.message, cl.reply, cl.level,
                cl.demand_answer AS demandAnswer, cl.offline
           FROM coach_log cl
           LEFT JOIN knowledge_point k ON k.id = cl.kp_id
           LEFT JOIN question q ON q.id = cl.question_id
          WHERE cl.created_at >= ? AND cl.created_at <= ?
          ORDER BY cl.created_at DESC
          LIMIT 8`,
        startIso,
        endIso
      )
      .map((r) => ({
        id: r.id,
        at: r.at,
        kpId: r.kpId,
        kpName: r.kpName,
        questionStem: r.questionStem,
        message: r.message,
        reply: r.reply,
        level: Number(r.level),
        demandAnswer: Boolean(r.demandAnswer),
        offline: Boolean(r.offline)
      }))

    const answerDemands = Number(totalsRow?.demands ?? 0)
    const tips: string[] = []
    if (asks === 0) {
      tips.push('本周期还没有追问记录。答题时右上角「问问教练」可以针对当前这道题提问，教练只给思路不给答案。')
    } else {
      const top = byKp[0]
      if (top && top.asks >= 2) {
        tips.push(
          `「${top.name}」被追问了 ${top.asks} 次，说明这道关口的铺垫还不够：建议先回到教材对应段落，用自己的话把这部分讲一遍，再做 3~5 道同类题。`
        )
      }
      if (answerDemands >= 2 || (asks >= 4 && answerDemands / asks >= 0.4)) {
        tips.push(
          `有 ${answerDemands} 次是直接要答案（占总追问 ${Math.round((answerDemands / asks) * 100)}%）。可以约定一个小规则：先写下自己想到的第一步，再来问教练，这样追问才真正帮到思考。`
        )
      }
      if (Number(totalsRow?.deep ?? 0) >= Math.max(3, Math.ceil(asks * 0.5))) {
        tips.push('有一半以上的追问停在“给方向/给关键一步”这一级，说明基础环节还比较吃力，可以把每次练习的题量调小、多留时间讲思路。')
      }
      if (Number(totalsRow?.offline ?? 0) > 0) {
        tips.push(
          `有 ${Number(totalsRow?.offline ?? 0)} 次追问走了离线引导（当时模型不可用）。若希望得到更细致的追问，可到「模型配置」检查模型是否可用。`
        )
      }
      if (tips.length === 0) {
        tips.push('追问节奏很健康：基本是在自己想过之后才来问，继续保持。')
      }
    }

    return {
      days,
      generatedAt: nowIso(),
      totals: {
        asks,
        questions: Number(totalsRow?.questions ?? 0),
        answerDemands,
        offline: Number(totalsRow?.offline ?? 0),
        deepAsks: Number(totalsRow?.deep ?? 0)
      },
      byKp,
      recent,
      tips
    }
  }

  private bump(key: string, state: AskState): void {
    state.count += 1
    state.updatedAt = Date.now()
    this.states.set(key, state)
    // 简单清理：状态超过 200 条时丢掉最旧的，避免长期运行内存增长
    if (this.states.size > 200) {
      const oldest = [...this.states.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0]
      if (oldest) this.states.delete(oldest[0])
    }
  }

  private remaining(count: number): number {
    return Math.max(0, MAX_ASKS_PER_QUESTION - count)
  }

  private suggestions(level: number): string[] {
    if (level === 1) return ['这一步为什么要这样做？', '我卡在第一步', '给我一点方向']
    if (level === 2) return ['能给一个类似的小例子吗？', '我还是没懂，再具体一点']
    return ['我按这个思路算一遍', '帮我检查一下我的思路']
  }

  private buildContext(
    question: ReturnType<QuestionRepo['getQuestion']>,
    kpMeta: ReturnType<KnowledgeRepo['getKpMeta']>,
    level: number,
    answered: boolean
  ): string {
    const lines: string[] = []
    if (kpMeta) {
      lines.push(
        `学段年级：${subjectLabel(kpMeta.subject)} · ${gradeLabelOf(normalizeStage(kpMeta.stage), kpMeta.grade)}`
      )
      lines.push(`知识点：${kpMeta.name}${kpMeta.description ? `（${kpMeta.description.slice(0, 200)}）` : ''}`)
    }
    if (question) {
      lines.push(`题型：${question.type}`)
      lines.push(`题目：${question.stem}`)
      if (question.options_json) {
        try {
          const options = JSON.parse(question.options_json) as string[]
          lines.push(`选项：${options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join('；')}`)
        } catch {
          // 选项解析失败时不影响追问
        }
      }
      lines.push(`参考答案（只给你自己看，绝对不要写给学生）：${question.answer}`)
      if (question.steps_json) {
        try {
          const steps = JSON.parse(question.steps_json) as string[]
          lines.push(`参考步骤（不要整段念出来，按级别挑一小步）：${steps.join(' / ')}`)
        } catch {
          // 步骤解析失败时不影响追问
        }
      }
    }
    lines.push(
      `当前提示级别：${level} 级（1=只反问学生想到哪一步；2=给方向/方法；3=给关键的那一小步）。`
    )
    lines.push(
      answered
        ? '学生已经作答，可以讲思路和为什么，但仍先让学生自己说出理解，再补充。'
        : '学生还没作答：不要透露答案或正确选项，只做引导。'
    )
    lines.push('请用一句提问 + 一句提示回答，120 字以内。')
    return lines.join('\n')
  }

  /** 模型偶尔会不听话直接报答案，这里做最后一道闸：命中就换成引导话术 */
  private stripAnswerLeak(
    reply: string,
    question: ReturnType<QuestionRepo['getQuestion']>,
    answered: boolean
  ): { text: string; stripped: boolean } {
    if (answered || !question) return { text: reply, stripped: false }
    const answer = (question.answer ?? '').trim()
    const letterLeak = /(正确)?答案(是|为|应该?是)?\s*[:：]?\s*[A-Fa-f](?![a-zA-Z])/.test(reply)
    const textLeak = answer.length >= 2 && reply.includes(answer)
    if (!letterLeak && !textLeak) return { text: reply, stripped: false }
    const hint = this.nudgeReply(this.parseJsonArray(question.steps_json), null, 2)
    return { text: hint, stripped: true }
  }

  private parseJsonArray(raw: string | null): string[] {
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  private nudgeReply(steps: string[], description: string | null, level: number): string {
    if (level >= 3) {
      const step = steps[0] ?? description
      if (step) return `答案我先不说，但可以给你最关键的第一步：${step}。你顺着这一步往下推，卡住再告诉我卡在哪一句。`
      return '答案我先不说。你先说说：题目给了哪些条件，要求的是什么？把这两点写出来，思路就出来一半了。'
    }
    if (level === 2 && steps.length > 0) {
      return `先不急着看结果。想一想：${steps[0]} 这一步你能自己走一遍吗？走不通就告诉我你在哪一句停住了。`
    }
    return '自己想出来的才记得住，所以答案我先不说。你先告诉我：这道题在问什么？你已经想到哪一步了？'
  }

  /** 没有可用模型时的本地兜底：用题目自带的步骤做分级引导，保证追问边栏永远有回应 */
  private fallbackReply(
    message: string,
    question: ReturnType<QuestionRepo['getQuestion']>,
    kpMeta: ReturnType<KnowledgeRepo['getKpMeta']>,
    level: number
  ): string {
    const steps = this.parseJsonArray(question?.steps_json ?? null)
    // 不含模型错误原文（对学习者没意义），管理员可在「模型配置」里排查
    const head = '（离线引导：AI 暂时不可用）'
    if (level >= 3 && steps.length > 0) {
      return `${head}\n先看最关键的一步：${steps[0]}\n你能顺着这一步把后面推完吗？推不动就把你写到的地方发给我。`
    }
    if (level === 2) {
      const kp = kpMeta?.description ? `这题考的是「${kpMeta.name}」：${kpMeta.description.slice(0, 80)}。` : kpMeta ? `这题考的是「${kpMeta.name}」。` : ''
      const step = steps[0] ? `可以从这里下手：${steps[0]}` : '先把题目条件逐条列出来，再想它们之间能推出什么。'
      return `${head}\n${kp}${step}\n你觉得第一步该先做什么？`
    }
    const kpLine = kpMeta ? `这题考的是「${kpMeta.name}」${kpMeta.description ? `：${kpMeta.description.slice(0, 80)}` : ''}。` : ''
    return `${head}\n${kpLine}我先不告诉你答案。你能说说：${message.includes('不会') ? '你读到哪一句开始不确定了？' : '你已经想到哪一步了？'}把会的部分先写出来，我们再一起往前推。`
  }
}


