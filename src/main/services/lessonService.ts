import type { FlashcardDTO, LessonDTO, LessonDueCardDTO, LessonRefDTO, StudyOverviewItemDTO } from '@shared/types'
import { extractJson } from '../ai/validator'
import type { ModelService } from '../ai/modelService'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import { masteryLevel, type KnowledgeRepo, type KpMetaRow } from '../repositories/learningRepo'
import type { TextbookRepo } from '../repositories/textbookRepo'
import { AppError } from '../util/errors'
import { nowIso, safeJsonParse } from '../util/helpers'

const DAY_MS = 24 * 60 * 60 * 1000
/** 记忆盒子对应的间隔（天）：0 → 当天再练，1 → 1 天，2 → 3 天，3 → 7 天，4 → 14 天 */
const BOX_DAYS = [0, 1, 3, 7, 14]
const RETRY_MS = 10 * 60 * 1000
const MAX_CARDS = 8

export interface LessonServiceDeps {
  db: Db
  knowledge: KnowledgeRepo
  textbooks: TextbookRepo
  models: ModelService
  logger?: Logger
}

interface LessonRow {
  kp_id: string
  summary: string
  points_json: string
  example: string | null
  refs_json: string
  cards_json: string
  source: string
  model_used: string | null
  created_at: string
  updated_at: string
}

interface CardRow {
  id: string
  front: string
  back: string
}

interface ReviewRow {
  card_id: string
  kp_id: string
  box: number
  reps: number
  lapses: number
  due_at: string
  last_answer_at: string | null
  updated_at: string
}

interface Draft {
  summary: string
  points: string[]
  example: string | null
  refs: LessonRefDTO[]
  cards: { front: string; back: string }[]
  source: 'ai' | 'local'
  modelUsed: string | null
}

const SYSTEM_PROMPT = `你是 StudyBuddy 的讲解老师，正在给一位学生准备“读一读”的讲解和“记一记”的闪卡。
遵循学习科学里被验证过的做法：
1) 先用一句话讲清这个知识点是什么、有什么用（先整体后细节）。
2) 再拆成 3~6 个要点，每个要点一句话，讲清“为什么/怎么做”，不要堆术语。
3) 给一个具体的小例子或自问自答，帮助学生把抽象概念落到具体情境。
4) 闪卡遵循“最小信息原则”：正面只问一件事，背面答案短、可自评；避免一张卡塞多个概念。
5) 语言跟着学段走：小学用生活化短句，中学讲清推理，大学/研究生可以直接用专业表述。
只输出 JSON，不要任何解释文字。`

const guessStageHint = (stage: string): string => {
  switch (stage) {
    case 'primary':
      return '小学：用生活化比喻，句子短，避免抽象术语。'
    case 'junior':
      return '初中：讲清步骤和理由，可以引入简单公式。'
    case 'senior':
      return '高中：强调概念之间的联系与典型题型思路。'
    case 'college':
      return '大学：可用专业术语，讲清定义、条件和适用范围。'
    case 'graduate':
      return '研究生：直接使用领域术语，突出方法、假设与边界。'
    default:
      return '用清楚、具体的中文讲。'
  }
}

/** 把一段正文切成句子，供本地讲解抽取要点 */
function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6)
}

/** 读一读 · 记一记：按知识点生成讲解与闪卡，并维护简易间隔复习 */
export class LessonService {
  constructor(private readonly deps: LessonServiceDeps) {}

  /** 学习端总览：哪些知识点可以读、有没有闪卡、今天有多少张到期 */
  overview(): {
    items: StudyOverviewItemDTO[]
    lessonCount: number
    cardCount: number
    dueTotal: number
  } {
    const rows = this.deps.knowledge.listGraphRows()
    const lessons = new Map(this.listLessons().map((l) => [l.kp_id, l]))
    const reviews = new Map(this.listReviews().map((r) => [r.card_id, r]))
    const now = Date.now()
    const items: StudyOverviewItemDTO[] = []
    let dueTotal = 0
    let cardCount = 0

    for (const row of rows) {
      const lesson = lessons.get(row.kp_id)
      const cards: CardRow[] = lesson ? (safeJsonParse<CardRow[]>(lesson.cards_json, []) ?? []) : []
      let due = 0
      for (const card of cards) {
        const review = reviews.get(this.cardKey(row.kp_id, card.id))
        if (!review || new Date(review.due_at).getTime() <= now) due += 1
      }
      cardCount += cards.length
      dueTotal += due
      items.push({
        kpId: row.kp_id,
        kpName: row.name,
        stage: row.stage,
        grade: row.grade,
        subject: row.subject,
        textbookId: row.textbook_id,
        textbookTitle: row.textbook_title,
        chapterId: row.chapter_id,
        chapterTitle: row.chapter_title,
        mastery: row.mastery ?? 0.3,
        level: masteryLevel({ practiceCount: row.practice_count ?? 0, mastery: row.mastery ?? 0.3 }),
        practiceCount: row.practice_count ?? 0,
        hasLesson: !!lesson,
        cardCount: cards.length,
        dueCount: due
      })
    }
    return { items, lessonCount: lessons.size, cardCount, dueTotal }
  }

  /** 读一读：取讲解（第一次调用时生成并缓存，refresh=true 强制重生成） */
  async lesson(kpId: string, refresh = false): Promise<LessonDTO> {
    const meta = this.deps.knowledge.getKpMeta(kpId)
    if (!meta) throw new AppError('NOT_FOUND', '知识点不存在或所在教材已删除')
    const cached = this.getLessonRow(kpId)
    if (cached && !refresh) return this.toDTO(cached, meta)

    const draft = await this.buildDraft(meta)
    const now = nowIso()
    const cards = draft.cards.slice(0, MAX_CARDS).map((c, i) => ({ id: `c${i + 1}`, front: c.front, back: c.back }))
    this.deps.db.run(
      `INSERT INTO lesson (kp_id, summary, points_json, example, refs_json, cards_json, source, model_used, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(kp_id) DO UPDATE SET
         summary = excluded.summary, points_json = excluded.points_json, example = excluded.example,
         refs_json = excluded.refs_json, cards_json = excluded.cards_json, source = excluded.source,
         model_used = excluded.model_used, updated_at = excluded.updated_at`,
      kpId,
      draft.summary,
      JSON.stringify(draft.points),
      draft.example,
      JSON.stringify(draft.refs),
      JSON.stringify(cards),
      draft.source,
      draft.modelUsed,
      cached?.created_at ?? now,
      now
    )
    this.deps.logger?.info('lesson', 'lesson generated', { kpId, source: draft.source, cards: cards.length })
    return this.toDTO(this.getLessonRow(kpId)!, meta)
  }

  /** 记一记：到期卡片队列（默认整个库，可按知识点过滤） */
  dueCards(input: { kpId?: string; limit?: number } = {}): LessonDueCardDTO[] {
    const limit = Math.max(1, Math.min(100, Math.round(input.limit ?? 20)))
    const lessons = this.listLessons().filter((l) => !input.kpId || l.kp_id === input.kpId)
    const reviews = new Map(this.listReviews().map((r) => [r.card_id, r]))
    const now = Date.now()
    const out: LessonDueCardDTO[] = []
    for (const lesson of lessons) {
      const meta = this.deps.knowledge.getKpMeta(lesson.kp_id)
      if (!meta) continue
      const cards = safeJsonParse<CardRow[]>(lesson.cards_json, []) ?? []
      for (const card of cards) {
        const key = this.cardKey(lesson.kp_id, card.id)
        const review = reviews.get(key)
        const dueAt = review?.due_at ?? null
        const isNew = !review
        if (!isNew && dueAt && new Date(dueAt).getTime() > now) continue
        out.push({
          kpId: lesson.kp_id,
          kpName: meta.name,
          textbookTitle: meta.textbook_title,
          chapterTitle: meta.chapter_title,
          cardId: card.id,
          front: card.front,
          back: card.back,
          box: review?.box ?? 0,
          dueAt,
          isNew
        })
      }
    }
    out.sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))
    return out.slice(0, limit)
  }

  /** 记一记：自评「记住了 / 没记住」，按盒子推进或退回 */
  reviewCard(input: { kpId: string; cardId: string; remembered: boolean }): {
    cardId: string
    box: number
    dueAt: string
    remaining: number
    nextLabel: string
  } {
    const lesson = this.getLessonRow(input.kpId)
    if (!lesson) throw new AppError('NOT_FOUND', '这个知识点还没有讲解，先「读一读」再记卡片')
    const cards = safeJsonParse<CardRow[]>(lesson.cards_json, []) ?? []
    const card = cards.find((c) => c.id === input.cardId)
    if (!card) throw new AppError('NOT_FOUND', '卡片不存在，可能讲解已重新生成')
    const key = this.cardKey(input.kpId, input.cardId)
    const existing = this.getReviewRow(key)
    const prevBox = existing?.box ?? 0
    const box = input.remembered ? Math.min(BOX_DAYS.length - 1, prevBox + 1) : Math.max(0, prevBox - 1)
    const intervalMs = input.remembered ? BOX_DAYS[box] * DAY_MS : RETRY_MS
    const dueAt = new Date(Date.now() + (box === 0 && input.remembered ? DAY_MS : intervalMs)).toISOString()
    const now = nowIso()
    this.deps.db.run(
      `INSERT INTO flashcard_review (card_id, kp_id, box, reps, lapses, due_at, last_answer_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(card_id) DO UPDATE SET
         box = excluded.box, reps = excluded.reps, lapses = excluded.lapses,
         due_at = excluded.due_at, last_answer_at = excluded.last_answer_at, updated_at = excluded.updated_at`,
      key,
      input.kpId,
      box,
      (existing?.reps ?? 0) + 1,
      (existing?.lapses ?? 0) + (input.remembered ? 0 : 1),
      dueAt,
      now,
      now
    )
    const nextLabel = input.remembered
      ? box <= 1
        ? '明天再见'
        : `${BOX_DAYS[box]} 天后再见`
      : '10 分钟后再来一次'
    return { cardId: input.cardId, box, dueAt, remaining: this.dueCards({ limit: 100 }).length, nextLabel }
  }

  /** 清空某个知识点的讲解缓存（重新生成前用） */
  clear(kpId: string): void {
    this.deps.db.run('DELETE FROM lesson WHERE kp_id = ?', kpId)
    this.deps.db.run('DELETE FROM flashcard_review WHERE kp_id = ?', kpId)
  }

  /* ------------------------------- 内部实现 ------------------------------- */

  private async buildDraft(meta: KpMetaRow): Promise<Draft> {
    const quotes = this.collectQuotes(meta)
    if (this.deps.models.isAvailable()) {
      try {
        const ai = await this.askModel(meta, quotes)
        if (ai) return ai
      } catch (err) {
        this.deps.logger?.error('lesson', 'ai lesson failed, fallback to local', {
          kpId: meta.kp_id,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }
    return this.localDraft(meta, quotes)
  }

  private async askModel(meta: KpMetaRow, quotes: string[]): Promise<Draft | null> {
    const outline = [
      `知识点：${meta.name}`,
      `教材：${meta.textbook_title}`,
      meta.chapter_title ? `章节：${meta.chapter_title}` : '',
      `学段要求：${guessStageHint(meta.stage)}`,
      meta.description ? `教材里的说明：${meta.description}` : '',
      quotes.length > 0 ? `教材原文参考：\n${quotes.map((q, i) => `${i + 1}. ${q}`).join('\n')}` : '',
      '',
      '请严格输出这个 JSON（不要代码块标记）：',
      '{"summary":"一句话讲清它是什么、有什么用","points":["要点1","要点2","要点3"],"example":"一个具体的小例子","cards":[{"front":"问题","back":"简短答案"}]}',
      'points 3~6 条；cards 3~6 张，每张只问一件事。'
    ]
      .filter(Boolean)
      .join('\n')

    const res = await this.deps.models.chat('lesson', {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: outline }
      ],
      temperature: 0.4,
      maxTokens: 1200,
      timeoutMs: 60000
    })
    const parsed = extractJson(res.text)
    if (!parsed || typeof parsed !== 'object') return null
    const obj = parsed as Record<string, unknown>
    const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
    const points = Array.isArray(obj.points) ? obj.points.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim()) : []
    const example = typeof obj.example === 'string' && obj.example.trim() ? obj.example.trim() : null
    const cardsRaw = Array.isArray(obj.cards) ? obj.cards : []
    const cards = cardsRaw
      .map((c) => c as Record<string, unknown>)
      .filter((c) => typeof c.front === 'string' && typeof c.back === 'string')
      .map((c) => ({ front: (c.front as string).trim(), back: (c.back as string).trim() }))
      .filter((c) => c.front.length > 0 && c.back.length > 0)
    if (!summary || points.length === 0 || cards.length === 0) return null

    const refs: LessonRefDTO[] = this.collectRefs(meta, quotes)
    return {
      summary,
      points: points.slice(0, 6),
      example,
      refs,
      cards: cards.slice(0, MAX_CARDS),
      source: 'ai',
      modelUsed: this.deps.models.getDefaultRow()?.text_model ?? null
    }
  }

  private localDraft(meta: KpMetaRow, quotes: string[]): Draft {
    const desc = (meta.description ?? '').trim()
    const sentences = quotes.flatMap((q) => splitSentences(q))
    const summary = desc
      ? desc.length > 90
        ? `${desc.slice(0, 88)}…`
        : desc
      : `「${meta.name}」是《${meta.textbook_title}》里的一个知识点，先弄清楚它是什么、能解决什么问题。`

    // 要点：只用教材原文，但去掉与摘要重复的那句，避免「摘要 = 要点1」
    const points: string[] = []
    const pushPoint = (s: string): void => {
      const text = s.trim()
      if (!text || text.length > 160) return
      if (text === summary || summary.startsWith(text.slice(0, Math.min(text.length, 24)))) return
      if (points.some((p) => p === text || p.includes(text) || text.includes(p))) return
      points.push(text)
    }
    for (const s of sentences.filter((s) => s.includes(meta.name))) pushPoint(s)
    for (const s of sentences) pushPoint(s)
    if (points.length === 0) {
      points.push(`先弄清楚「${meta.name}」的定义、成立条件和它解决什么问题。`)
      points.push('合上书用自己的话讲一遍，讲不顺的地方就是还没懂的地方。')
    }

    const example =
      sentences.find((s) => /例如|比如|举例|例：/.test(s) && s.includes(meta.name)) ??
      sentences.find((s) => /\d/.test(s) && s !== summary) ??
      (quotes[0] ? `教材原句：${quotes[0].slice(0, 120)}` : null)

    const cards: { front: string; back: string }[] = [
      {
        front: `「${meta.name}」是什么？用自己的话说一遍。`,
        back: desc || points[0] || summary
      }
    ]
    const feature = points.find((p) => p !== desc) ?? points[0]
    if (feature && feature !== cards[0].back) {
      cards.push({ front: `「${meta.name}」最关键的特征 / 条件是什么？`, back: feature.slice(0, 140) })
    }
    cards.push({
      front: `什么情况下会用到「${meta.name}」？`,
      back: example ? example.slice(0, 140) : `做${meta.subject}相关题目、遇到同类问题时用到它。`
    })
    return {
      summary,
      points: points.slice(0, 5),
      example,
      refs: this.collectRefs(meta, quotes),
      cards,
      source: 'local',
      modelUsed: null
    }
  }

  private collectQuotes(meta: KpMetaRow): string[] {
    try {
      const chunks = this.deps.textbooks.listChunks(meta.textbook_id)
      return chunks
        .filter((c) => (c.kp_ids_json ?? '').includes(meta.kp_id))
        .slice(0, 6)
        .map((c) => c.content.replace(/\s+/g, ' ').trim())
        .filter((c) => c.length > 10)
    } catch {
      return []
    }
  }

  private collectRefs(meta: KpMetaRow, quotes: string[]): LessonRefDTO[] {
    const fromRef = safeJsonParse<{ quote?: string; page?: number } | null>(meta.textbook_ref_json, null)
    const refs: LessonRefDTO[] = []
    if (fromRef?.quote) refs.push({ quote: fromRef.quote, page: fromRef.page ?? null })
    for (const quote of quotes.slice(0, 2)) {
      const sentence = quote.length > 160 ? `${quote.slice(0, 160)}…` : quote
      if (!refs.some((r) => r.quote === sentence)) refs.push({ quote: sentence, page: null })
    }
    return refs.slice(0, 3)
  }

  private cardKey(kpId: string, cardId: string): string {
    return `${kpId}:${cardId}`
  }

  private listLessons(): LessonRow[] {
    return this.deps.db.all<LessonRow>('SELECT * FROM lesson')
  }

  private listReviews(): ReviewRow[] {
    return this.deps.db.all<ReviewRow>('SELECT * FROM flashcard_review')
  }

  private getLessonRow(kpId: string): LessonRow | undefined {
    return this.deps.db.get<LessonRow>('SELECT * FROM lesson WHERE kp_id = ?', kpId)
  }

  private getReviewRow(cardId: string): ReviewRow | undefined {
    return this.deps.db.get<ReviewRow>('SELECT * FROM flashcard_review WHERE card_id = ?', cardId)
  }

  private toDTO(row: LessonRow, meta: KpMetaRow): LessonDTO {
    const reviews = new Map(
      this.deps.db
        .all<ReviewRow>('SELECT * FROM flashcard_review WHERE kp_id = ?', row.kp_id)
        .map((r) => [r.card_id, r])
    )
    const cards: FlashcardDTO[] = (safeJsonParse<CardRow[]>(row.cards_json, []) ?? []).map((card) => {
      const review = reviews.get(this.cardKey(row.kp_id, card.id))
      return {
        id: card.id,
        front: card.front,
        back: card.back,
        box: review?.box ?? 0,
        dueAt: review?.due_at ?? null,
        reps: review?.reps ?? 0,
        lapses: review?.lapses ?? 0
      }
    })
    return {
      kpId: row.kp_id,
      kpName: meta.name,
      stage: meta.stage,
      grade: meta.grade,
      subject: meta.subject,
      textbookId: meta.textbook_id,
      textbookTitle: meta.textbook_title,
      chapterTitle: meta.chapter_title,
      summary: row.summary,
      points: safeJsonParse<string[]>(row.points_json, []) ?? [],
      example: row.example,
      refs: safeJsonParse<LessonRefDTO[]>(row.refs_json, []) ?? [],
      cards,
      source: row.source === 'ai' ? 'ai' : 'local',
      modelUsed: row.model_used,
      updatedAt: row.updated_at
    }
  }
}
