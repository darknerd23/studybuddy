import type { CauseCode, UiMode } from '@shared/enums'
import { CAUSE_LABEL, subjectLabel, uiModeForStages } from '@shared/enums'
import type { DailyStatDTO, ReportAiSummaryDTO, ReportDTO, WeekStatDTO, WeakKpReportItemDTO } from '@shared/types'
import type { ModelService } from '../ai/modelService'
import { friendlyModelError } from '../ai/modelService'
import type { Db, SqlParam } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { KnowledgeRepo } from '../repositories/learningRepo'
import { masteryLevel } from '../repositories/learningRepo'
import { AppError } from '../util/errors'
import { nowIso, safeJsonParse, truncate } from '../util/helpers'
import { localDateKey } from './reviewService'

/** 错因对应的具体做法（不含人称，避免“小学管理员专用”口吻） */
const CAUSE_SUGGESTION: Record<CauseCode, string> = {
  concept_unclear: '建议先回看教材原文，把概念用自己的话说一遍，再做 3~5 道基础题巩固。',
  misread: '建议做题前先圈出关键词，把题目读两遍再动笔，减少漏看条件。',
  calculation: '建议每天安排 5 分钟计算小练习，养成一步一步写过程、做完验算的习惯。',
  method_missing: '建议一起看分步提示，先说出“第一步做什么”，再练 2~3 道同类题。',
  careless: '建议放慢书写速度，做完后专门留 1 分钟检查符号、单位和抄写。',
  transfer_fail: '建议多做几道“换一种问法”的变式题，把知识用到新情境里，而不是只记原题。'
}

/** 报告人称：小学用“学生”，中学用“学习者”，成人自学用“你” */
const REPORT_WHO: Record<UiMode, string> = {
  kid: '学生',
  teen: '学习者',
  adult: '你'
}

interface AnswerRow {
  is_correct: number
  cause_code: string | null
  created_at: string
  kp_id: string | null
  session_subject: string | null
  session_mode: string | null
  elapsed_sec: number | null
  textbook_subject: string | null
}

interface SessionSummaryRow {
  id: string
  started_at: string
  elapsed_sec: number
  status: string
}

export interface ReportServiceDeps {
  db: Db
  knowledge: KnowledgeRepo
  models: ModelService
  logger?: Logger
}

/** 管理员学习报告：近 N 天练习、正确率、错因分布、薄弱知识点、进步榜与家庭建议（全部本地统计，离线可用） */
export class ReportService {
  constructor(private readonly deps: ReportServiceDeps) {}

  report(daysInput = 7): ReportDTO {
    const days = Math.max(1, Math.min(90, Math.round(daysInput || 7)))
    const uiMode = this.resolveUiMode()
    const who = REPORT_WHO[uiMode]
    const now = new Date()
    const start = new Date(now.getTime())
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - (days - 1))
    const startIso = start.toISOString()
    const endIso = now.toISOString()

    const answers = this.deps.db.all<AnswerRow>(
      `SELECT sa.is_correct, sa.cause_code, sa.created_at, sa.kp_id,
              ps.subject AS session_subject, ps.mode AS session_mode, ps.elapsed_sec AS elapsed_sec,
              t.subject AS textbook_subject
       FROM student_answer sa
       LEFT JOIN practice_session ps ON ps.id = sa.session_id
       LEFT JOIN question q ON q.id = sa.question_id
       LEFT JOIN textbook t ON t.id = q.textbook_id
       WHERE sa.created_at >= ? AND sa.created_at <= ?
       ORDER BY sa.created_at ASC`,
      startIso,
      endIso
    )
    const sessions = this.deps.db.all<SessionSummaryRow>(
      'SELECT id, started_at, elapsed_sec, status FROM practice_session WHERE started_at >= ? AND started_at <= ?',
      startIso,
      endIso
    )

    // 每日统计（按本地日期归档，没有练习的日期补 0）
    const dayMap = new Map<string, { answered: number; correct: number }>()
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime())
      d.setDate(start.getDate() + i)
      dayMap.set(localDateKey(d), { answered: 0, correct: 0 })
    }
    for (const a of answers) {
      const key = localDateKey(new Date(a.created_at))
      const bucket = dayMap.get(key) ?? { answered: 0, correct: 0 }
      bucket.answered += 1
      if (a.is_correct) bucket.correct += 1
      dayMap.set(key, bucket)
    }
    const daily: DailyStatDTO[] = [...dayMap.entries()].map(([date, v]) => ({
      date,
      answered: v.answered,
      correct: v.correct,
      accuracy: v.answered === 0 ? 0 : Math.round((v.correct / v.answered) * 100) / 100
    }))
    const activeDays = [...dayMap.values()].filter((v) => v.answered > 0).length

    // 学科维度
    const subjectMap = new Map<string, { answered: number; correct: number }>()
    for (const a of answers) {
      const key = a.session_subject || a.textbook_subject || 'other'
      const bucket = subjectMap.get(key) ?? { answered: 0, correct: 0 }
      bucket.answered += 1
      if (a.is_correct) bucket.correct += 1
      subjectMap.set(key, bucket)
    }
    const subjects = [...subjectMap.entries()]
      .map(([subject, v]) => ({
        subject,
        label: subject === 'other' ? '综合' : subjectLabel(subject),
        answered: v.answered,
        accuracy: v.answered === 0 ? 0 : Math.round((v.correct / v.answered) * 100) / 100
      }))
      .sort((a, b) => b.answered - a.answered)

    // 错因分布
    const causeMap = new Map<string, number>()
    for (const a of answers) {
      if (a.is_correct || !a.cause_code) continue
      causeMap.set(a.cause_code, (causeMap.get(a.cause_code) ?? 0) + 1)
    }
    const errorCauses = [...causeMap.entries()]
      .map(([code, count]) => ({
        code: code as CauseCode,
        name: (CAUSE_LABEL as Record<string, string>)[code] ?? code,
        count
      }))
      .sort((a, b) => b.count - a.count)

    // 掌握度概况与薄弱知识点
    const counts = this.deps.knowledge.counts()
    const graphRows = this.deps.knowledge.listGraphRows()
    const weakKps: WeakKpReportItemDTO[] = graphRows
      .filter((r) => (r.practice_count ?? 0) > 0)
      .map((r) => {
        const practiceCount = Number(r.practice_count ?? 0)
        const mastery = Number(r.mastery ?? 0.3)
        const level = masteryLevel({ practiceCount, mastery })
        const distribution = safeJsonParse<Record<string, number>>(r.error_distribution_json, {})
        const errorTop = Object.entries(distribution)
          .filter(([, n]) => n > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([code, count]) => ({
            code: code as CauseCode,
            name: (CAUSE_LABEL as Record<string, string>)[code] ?? code,
            count
          }))
        const topCode = errorTop[0]?.code
        return {
          kpId: r.kp_id,
          name: r.name,
          chapterTitle: r.chapter_title,
          textbookTitle: r.textbook_title,
          mastery,
          accuracy: Number(r.accuracy ?? 0),
          practiceCount,
          level,
          errorTop,
          suggestion: topCode ? CAUSE_SUGGESTION[topCode] : '坚持每天少量练习，并用错题复习功能定期回顾，效果会更稳固。',
          _sortMastery: mastery
        }
      })
      .filter((k) => k.level === 'weak' || k.level === 'learning')
      .sort((a, b) => a._sortMastery - b._sortMastery || a.accuracy - b.accuracy)
      .slice(0, 5)
      .map(({ _sortMastery: _drop, ...rest }) => rest)

    // 进步榜：区间内掌握度提升明显的知识点
    const history = this.deps.db.all<{ kp_id: string; mastery: number; recorded_at: string; name: string }>(
      `SELECT mh.kp_id, mh.mastery, mh.recorded_at, k.name
       FROM mastery_history mh JOIN knowledge_point k ON k.id = mh.kp_id
       WHERE mh.recorded_at >= ? AND mh.recorded_at <= ?
       ORDER BY mh.recorded_at ASC`,
      startIso,
      endIso
    )
    const firstByKp = new Map<string, { mastery: number; name: string }>()
    const lastByKp = new Map<string, { mastery: number; name: string }>()
    for (const h of history) {
      if (!firstByKp.has(h.kp_id)) firstByKp.set(h.kp_id, { mastery: h.mastery, name: h.name })
      lastByKp.set(h.kp_id, { mastery: h.mastery, name: h.name })
    }
    const improvements = [...lastByKp.entries()]
      .map(([kpId, last]) => {
        const first = firstByKp.get(kpId)!
        const delta = Math.round((last.mastery - first.mastery) * 1000) / 1000
        return {
          kpId,
          name: last.name,
          masteryBefore: Math.round(first.mastery * 1000) / 1000,
          masteryNow: Math.round(last.mastery * 1000) / 1000,
          delta
        }
      })
      .filter((i) => i.delta > 0.03)
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 5)

    const countScalar = (sql: string, params: SqlParam[]): number => {
      const row = this.deps.db.get<{ c: number }>(sql, ...params)
      return Number(row?.c ?? 0)
    }
    const mistakesNew = countScalar(
      "SELECT COUNT(*) AS c FROM mistake WHERE first_seen_at >= ? AND first_seen_at <= ? AND review_status != 'ignored'",
      [startIso, endIso]
    )
    const mistakesMastered = countScalar(
      "SELECT COUNT(*) AS c FROM mistake WHERE mastery_status = 'mastered' AND last_seen_at >= ? AND last_seen_at <= ? AND review_status != 'ignored'",
      [startIso, endIso]
    )
    const reviewsCompleted = countScalar(
      "SELECT COUNT(*) AS c FROM review_task WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at >= ? AND completed_at <= ?",
      [startIso, endIso]
    )

    const answeredCount = answers.length
    const correctCount = answers.filter((a) => a.is_correct).length
    const accuracy = answeredCount === 0 ? 0 : Math.round((correctCount / answeredCount) * 1000) / 1000
    const totalSec = sessions.reduce((s, r) => s + (r.elapsed_sec ?? 0), 0)
    const practiceMinutes = Math.round((totalSec / 60) * 10) / 10

    const suggestions: string[] = []
    if (answeredCount === 0) {
      suggestions.push('本周期还没有练习记录。可以先导入或生成教材，再从每天 10 分钟的练习开始。')
    } else {
      if (counts.weak > 0) {
        suggestions.push(`目前有 ${counts.weak} 个知识点处于“待加强”，建议每天安排 10~15 分钟完成「今日复习」，错题按遗忘曲线及时回顾效果最好。`)
      }
      if (errorCauses.length > 0) {
        const top = errorCauses[0]
        const tip = CAUSE_SUGGESTION[top.code as CauseCode]
        if (tip) suggestions.push(`本周期最常见的错因是“${top.name}”（${top.count} 次）。${tip}`)
      }
      if (accuracy >= 0.85 && answeredCount >= 8 && counts.mastered >= 3) {
        suggestions.push('整体正确率很高，可以适当尝试“进阶”和“挑战”层次的题目，保持学习动力。')
      } else if (accuracy < 0.6 && answeredCount >= 6) {
        suggestions.push('正确率还有提升空间，建议减少一次练习的题量，优先把错题的解析读懂，再逐步加量。')
      }
      if (mistakesNew > 0 && reviewsCompleted === 0) {
        suggestions.push(`这周产生的错题还没有完成过复习任务，记得每天花 5 分钟做一次「今日复习」。`)
      }
      if (activeDays <= Math.max(1, Math.floor(days / 3))) {
        suggestions.push('学习贵在坚持，短时高频比集中突击更有效：建议把练习分散到更多天，每次 10~15 分钟。')
      }
      suggestions.push(
        uiMode === 'adult'
          ? '把注意力放在“今天弄懂了哪一步”，不用单次正确率评价自己；难的内容拆成小块，每天推进一点更稳。'
          : `多肯定${who}的努力和进步过程，不公开比较名次或分数，帮助${who}建立“我能学会”的信心。`
      )
    }

    const { weeks, weekNote } = this.weeklyStats()

    // 追问记录：即使本周期还没答完一组题，只要问过教练也值得说一句
    const coachAsks = countScalar(
      'SELECT COUNT(*) AS c FROM coach_log WHERE created_at >= ? AND created_at <= ?',
      [startIso, endIso]
    )
    if (coachAsks > 0) {
      const coachTip = `本周期${who}在答题时追问了 ${coachAsks} 次。追问说明在主动想，但要留一步自己先写：先写下想到的第一步再问，效果比直接问“怎么做”好得多。`
      if (answeredCount === 0) {
        suggestions.push(coachTip)
      } else {
        suggestions.splice(suggestions.length - 1, 0, coachTip)
      }
    }

    return {
      days,
      uiMode,
      generatedAt: nowIso(),
      range: { start: startIso, end: endIso },
      overview: {
        practiceSessions: sessions.length,
        answeredCount,
        correctCount,
        accuracy,
        practiceMinutes,
        activeDays,
        mistakesNew,
        mistakesMastered,
        reviewsCompleted,
        masteryAvg: counts.avgMastery,
        masteredKps: counts.mastered,
        weakKps: counts.weak,
        totalKps: counts.totalKps
      },
      daily,
      weeks,
      weekNote,
      subjects,
      weakKps,
      improvements,
      errorCauses,
      suggestions
    }
  }

  /**
   * 近 8 周（含本周）的周对比：周一为一周开始，按本地日期归周。
   * 单日数字波动大、说明不了坚持的效果，按周看趋势才有判断价值。
   */
  private weeklyStats(): { weeks: WeekStatDTO[]; weekNote: string } {
    const WEEKS = 8
    const now = new Date()
    const todayKey = localDateKey(now)
    // 本周一（本地时间）
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const dow = (monday.getDay() + 6) % 7 // 周一=0
    monday.setDate(monday.getDate() - dow)
    const weekStarts: Date[] = []
    for (let i = WEEKS - 1; i >= 0; i--) {
      const d = new Date(monday.getTime())
      d.setDate(monday.getDate() - i * 7)
      weekStarts.push(d)
    }
    const earliest = weekStarts[0]
    const earliestIso = new Date(earliest.getTime()).toISOString()

    const answers = this.deps.db.all<{ is_correct: number; created_at: string }>(
      'SELECT is_correct, created_at FROM student_answer WHERE created_at >= ? ORDER BY created_at ASC',
      earliestIso
    )
    const sessions = this.deps.db.all<{ started_at: string; elapsed_sec: number }>(
      'SELECT started_at, elapsed_sec FROM practice_session WHERE started_at >= ?',
      earliestIso
    )
    const mistakes = this.deps.db.all<{ first_seen_at: string }>(
      "SELECT first_seen_at FROM mistake WHERE first_seen_at >= ? AND review_status != 'ignored'",
      earliestIso
    )

    const indexOfDate = (iso: string): number => {
      const t = new Date(iso).getTime()
      for (let i = 0; i < weekStarts.length; i++) {
        const start = weekStarts[i].getTime()
        if (t >= start && t < start + 7 * 24 * 3600 * 1000) return i
      }
      return -1
    }

    const buckets = weekStarts.map(() => ({
      answered: 0,
      correct: 0,
      daySet: new Set<string>(),
      sec: 0,
      mistakesNew: 0
    }))
    for (const a of answers) {
      const i = indexOfDate(a.created_at)
      if (i < 0) continue
      buckets[i].answered += 1
      if (a.is_correct) buckets[i].correct += 1
      buckets[i].daySet.add(localDateKey(new Date(a.created_at)))
    }
    for (const s of sessions) {
      const i = indexOfDate(s.started_at)
      if (i < 0) continue
      buckets[i].sec += s.elapsed_sec ?? 0
    }
    for (const m of mistakes) {
      const i = indexOfDate(m.first_seen_at)
      if (i < 0) continue
      buckets[i].mistakesNew += 1
    }

    const iso = (d: Date): string => localDateKey(d)
    const weeks: WeekStatDTO[] = weekStarts.map((start, i) => {
      const end = new Date(start.getTime())
      end.setDate(start.getDate() + 6)
      const b = buckets[i]
      const accuracy = b.answered === 0 ? 0 : Math.round((b.correct / b.answered) * 1000) / 1000
      const prev = i > 0 ? buckets[i - 1] : null
      const prevAccuracy = prev && prev.answered > 0 ? Math.round((prev.correct / prev.answered) * 1000) / 1000 : null
      return {
        weekStart: iso(start),
        weekEnd: iso(end),
        label: iso(end) >= todayKey && iso(start) <= todayKey ? '本周' : `${start.getMonth() + 1}/${start.getDate()}`,
        answered: b.answered,
        correct: b.correct,
        accuracy,
        activeDays: b.daySet.size,
        minutes: Math.round((b.sec / 60) * 10) / 10,
        mistakesNew: b.mistakesNew,
        answeredDelta: prev ? b.answered - prev.answered : null,
        accuracyDelta:
          prevAccuracy === null || b.answered === 0 ? null : Math.round((accuracy - prevAccuracy) * 1000) / 1000
      }
    })

    const thisWeek = weeks[weeks.length - 1]
    const lastWeek = weeks[weeks.length - 2]
    let weekNote: string
    const recentTotal = thisWeek.answered + (lastWeek?.answered ?? 0)
    if (recentTotal === 0) {
      const practiced = weeks.filter((w) => w.answered > 0).length
      weekNote =
        practiced === 0
          ? '最近 8 周还没有练习记录，先做一组小练习，这条曲线就会开始有变化。'
          : '最近两周没有练习记录，间隔太久容易忘；哪怕每天 10 分钟，也比集中突击一次更稳。'
    } else if (thisWeek.answered === 0) {
      weekNote = `本周还没开始练习，上周练了 ${lastWeek?.answered ?? 0} 题（正确率 ${Math.round((lastWeek?.accuracy ?? 0) * 100)}%），今天先补上一小步。`
    } else {
      const parts: string[] = [`本周已练 ${thisWeek.answered} 题，活跃 ${thisWeek.activeDays} 天`]
      if (lastWeek && lastWeek.answered > 0) {
        const diff = thisWeek.answered - lastWeek.answered
        parts.push(diff === 0 ? '题量跟上周持平' : diff > 0 ? `比上周多 ${diff} 题` : `比上周少 ${-diff} 题`)
        const accDiff = Math.round((thisWeek.accuracy - lastWeek.accuracy) * 100)
        if (lastWeek.accuracy > 0 && thisWeek.accuracy > 0) {
          parts.push(accDiff === 0 ? '正确率持平' : accDiff > 0 ? `正确率提高 ${accDiff} 个百分点` : `正确率下降 ${-accDiff} 个百分点`)
        }
      } else {
        parts.push('这是开始记录后的第一周有数据')
      }
      weekNote = `${parts.join('，')}。`
      if (thisWeek.accuracy > 0 && thisWeek.accuracy < 0.6 && thisWeek.answered >= 6) {
        weekNote += '正确率偏低时先减量练准，比多做题更有用。'
      } else if (thisWeek.activeDays >= 5) {
        weekNote += '一周练了 5 天以上，节奏很稳。'
      }
    }
    return { weeks, weekNote }
  }

  /** 按学习者现有的知识点学段推导报告口径（多学段取最低，避免成人库把小学口径顶掉） */
  private resolveUiMode(): UiMode {
    try {
      const kpStages = this.deps.db
        .all<{ stage: string | null }>('SELECT DISTINCT stage FROM knowledge_point WHERE stage IS NOT NULL')
        .map((r) => r.stage)
      if (kpStages.length > 0) return uiModeForStages(kpStages)
      const tbStages = this.deps.db
        .all<{ stage: string | null }>('SELECT DISTINCT stage FROM textbook')
        .map((r) => r.stage)
      return uiModeForStages(tbStages)
    } catch {
      return 'kid'
    }
  }

  /** 可选的 AI 总结：只把统计结果交给模型，不发送学生姓名等隐私信息；失败时由调用方降级到规则建议 */
  async aiSummary(daysInput = 7): Promise<ReportAiSummaryDTO> {
    if (!this.deps.models.isAvailable()) {
      throw new AppError('NO_MODEL', '还没有配置可用的模型，请先到「模型配置」里添加模型并设为默认')
    }
    const report = this.report(daysInput)
    const coachAsks = (() => {
      try {
        return this.deps.db.get<{ c: number }>(
          'SELECT COUNT(*) AS c FROM coach_log WHERE created_at >= ? AND created_at <= ?',
          report.range.start,
          report.range.end
        )?.c ?? 0
      } catch {
        return 0
      }
    })()
    const digest = {
      周期天数: report.days,
      练习次数: report.overview.practiceSessions,
      答题数: report.overview.answeredCount,
      正确题数: report.overview.correctCount,
      正确率: report.overview.accuracy,
      练习分钟数: report.overview.practiceMinutes,
      活跃天数: report.overview.activeDays,
      新增错题: report.overview.mistakesNew,
      已掌握错题: report.overview.mistakesMastered,
      完成复习任务: report.overview.reviewsCompleted,
      已掌握知识点: report.overview.masteredKps,
      待加强知识点: report.overview.weakKps,
      答题时追问教练次数: coachAsks,
      错因分布: report.errorCauses,
      薄弱知识点: report.weakKps.map((k) => ({
        知识点: k.name,
        掌握度: k.mastery,
        正确率: k.accuracy,
        练习次数: k.practiceCount,
        主要错因: k.errorTop.map((e) => e.name)
      })),
      进步明显的知识点: report.improvements.map((i) => ({ 知识点: i.name, 提升: i.delta }))
    }
    const reader =
      report.uiMode === 'adult'
        ? '你是一名平实、专业的学习教练，读者是正在自学的成年人本人'
        : report.uiMode === 'teen'
          ? '你是一名温和、专业的学习规划师，读者是中学生管理员'
          : '你是一名温和、专业的小学学习规划师，读者是小学生管理员'
    const system =
      `${reader}，负责写简短的阶段学习反馈。` +
      '要求：1) 只能依据给出的统计数据，不要编造未提供的细节；2) 不排名、不比较别人、不制造焦虑；' +
      '3) 先肯定努力与进步，再指出 1~2 个最值得关注的点，最后给出 2~3 条具体可执行的做法；' +
      '4) 语言平实亲切，控制在 180~280 字；5) 只输出正文，不要 markdown 标题。'
    const user = `以下是最近 ${report.days} 天的学习统计数据（JSON）：\n${JSON.stringify(digest)}\n\n请写一段阶段学习反馈。`
    try {
      const res = await this.deps.models.chat('report_summary', {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        temperature: 0.4,
        maxTokens: 700,
        timeoutMs: 45000
      })
      const text = res.text.trim().replace(/^```[a-z]*\n?|```$/g, '').trim()
      if (!text) throw new Error('模型返回为空')
      return {
        text: truncate(text, 1500),
        modelUsed: this.deps.models.getDefaultRow()?.text_model ?? null,
        generatedAt: nowIso()
      }
    } catch (err) {
      this.deps.logger?.warn('report', 'ai summary failed', err)
      if (err instanceof AppError) throw err
      throw new AppError('MODEL_FAILED', `AI 总结暂时不可用：${friendlyModelError(err)}`)
    }
  }
}