import type { ReviewTaskDTO } from '@shared/types'
import type { Db } from '../db/connection'
import type { KnowledgeRepo, MistakeRepo, QuestionRepo } from '../repositories/learningRepo'
import type { MistakeRowWithMeta } from '../repositories/learningRepo'
import type { FsrsCardRow, ReviewRepo, ReviewTaskRow } from '../repositories/reviewRepo'
import { nowIso, safeJsonParse, uid } from '../util/helpers'
import { scheduleFsrsCard, type FsrsPrevState, type ReviewRating } from './fsrs'

/** 本地日期键 YYYY-MM-DD（按设备本地时区，符合学生“今天”的直觉） */
export function localDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 今日到期截止时间：本地今天结束 与 2 小时后 取较晚者。
 * 这样即使临近午夜，“答错后 10 分钟再来一次”的卡片仍算今天到期；
 * 而“答对后明天再复习”的卡片不会提前混进今天的复习任务。
 */
export function dueCutoff(now: Date): Date {
  const endOfDay = new Date(now.getTime())
  endOfDay.setHours(23, 59, 59, 999)
  const horizon = new Date(now.getTime() + 2 * 3_600_000)
  return horizon.getTime() > endOfDay.getTime() ? horizon : endOfDay
}

export function taskRowToDTO(row: ReviewTaskRow): ReviewTaskDTO {
  return {
    id: row.id,
    date: row.scheduled_for,
    status: row.status === 'completed' ? 'completed' : 'pending',
    dueCount: safeJsonParse<string[]>(row.source_mistake_ids_json, []).length,
    mistakeIds: safeJsonParse<string[]>(row.source_mistake_ids_json, []),
    kpIds: safeJsonParse<string[]>(row.kp_ids_json, []),
    createdAt: row.created_at,
    completedAt: row.completed_at
  }
}

export interface DueEntry {
  mistake: MistakeRowWithMeta
  card: FsrsCardRow | null
}

/**
 * 周期复习服务（FSRS 可解释调度）：
 * - 每次作答结果为错题卡片评分：答错→Again，看提示后答对→Hard，独立答对→Good
 * - 每日任务：把今日到期（或未掌握且尚无卡片）的错题组成“今日复习”任务，幂等复用
 */
export class ReviewService {
  constructor(
    private readonly deps: {
      db: Db
      mistakes: MistakeRepo
      questions: QuestionRepo
      knowledge: KnowledgeRepo
      review: ReviewRepo
      clock?: () => Date
    }
  ) {}

  private now(): Date {
    return this.deps.clock ? this.deps.clock() : new Date()
  }

  /** 今日到期错题列表（最早到期优先；无卡片未掌握错题兜底纳入） */
  dueEntries(): DueEntry[] {
    const now = this.now()
    const cutoff = dueCutoff(now).toISOString()
    const cards = this.deps.review.listCardsDue(cutoff)
    const rowsById = new Map(this.deps.mistakes.listByIds(cards.map((c) => c.mistake_id)).map((m) => [m.id, m]))
    const out: DueEntry[] = []
    const seen = new Set<string>()
    for (const card of cards) {
      const mistake = rowsById.get(card.mistake_id)
      if (!mistake || mistake.review_status === 'ignored') continue
      seen.add(mistake.id)
      out.push({ mistake, card })
    }
    const missing = this.deps.mistakes
      .listByIds(this.deps.review.listMistakeIdsWithoutCard())
      .filter((m) => m.review_status !== 'ignored' && !seen.has(m.id))
    missing.sort((a, b) => (a.last_seen_at < b.last_seen_at ? -1 : a.last_seen_at > b.last_seen_at ? 1 : 0))
    for (const m of missing) out.push({ mistake: m, card: null })
    return out
  }

  dueCount(): number {
    return this.dueEntries().length
  }

  /** 生成或复用“今日复习”任务；没有到期错题时返回 null */
  ensureDailyTask(): ReviewTaskDTO | null {
    const now = this.now()
    const entries = this.dueEntries()
    if (entries.length === 0) return null
    const dayKey = localDateKey(now)
    const mistakeIds = entries.map((e) => e.mistake.id)
    const kpIds = [...new Set(entries.map((e) => e.mistake.kp_id))]
    const pending = this.deps.review.getPendingTaskForDay(dayKey)
    if (pending) {
      this.deps.review.updateTask(pending.id, {
        source_mistake_ids_json: JSON.stringify(mistakeIds),
        kp_ids_json: JSON.stringify(kpIds)
      })
      return taskRowToDTO(this.deps.review.getTask(pending.id)!)
    }
    const existing = this.deps.review.listTasksByDay(dayKey)
    const seq = existing.length + 1
    const row: ReviewTaskRow = {
      id: uid(),
      plan_id: 'daily-fsrs',
      scheduled_for: seq === 1 ? dayKey : `${dayKey}#${seq}`,
      batch_id: null,
      kp_ids_json: JSON.stringify(kpIds),
      source_mistake_ids_json: JSON.stringify(mistakeIds),
      status: 'pending',
      completed_at: null,
      created_at: nowIso()
    }
    this.deps.review.insertTask(row)
    return taskRowToDTO(row)
  }

  getTask(taskId: string): ReviewTaskDTO | null {
    const row = this.deps.review.getTask(taskId)
    return row ? taskRowToDTO(row) : null
  }

  completeTask(taskId: string): void {
    const row = this.deps.review.getTask(taskId)
    if (!row) return
    if (row.status === 'completed') return
    this.deps.review.updateTask(taskId, { status: 'completed', completed_at: nowIso() })
  }

  /** 记录一次错题复习结果并推进 FSRS 卡片 */
  recordAnswer(input: { mistakeId: string; rating: ReviewRating; at?: Date }): FsrsCardRow {
    const at = input.at ?? this.now()
    const prevRow = this.deps.review.getCard(input.mistakeId)
    const prev: FsrsPrevState | null = prevRow
      ? {
          stability: prevRow.stability,
          difficulty: prevRow.difficulty,
          scheduledDays: prevRow.scheduled_days,
          reps: prevRow.reps,
          lapses: prevRow.lapses,
          state: prevRow.state,
          dueAt: prevRow.due_at,
          lastReviewAt: prevRow.last_review_at,
          memoryStateJson: prevRow.memory_state_json ?? null
        }
      : null
    const res = scheduleFsrsCard(prev, input.rating, at)
    this.deps.review.upsertCard(input.mistakeId, {
      id: prevRow?.id ?? uid(),
      stability: res.stability,
      difficulty: res.difficulty,
      elapsedDays: res.elapsedDays,
      scheduledDays: res.scheduledDays,
      reps: res.reps,
      lapses: res.lapses,
      state: res.state,
      dueAt: res.dueAt,
      lastReviewAt: res.lastReviewAt,
      memoryStateJson: res.memoryStateJson,
      updatedAt: nowIso()
    })
    return this.deps.review.getCard(input.mistakeId)!
  }

  /** 最近的复习任务记录（供周报统计/调试） */
  recentTasks(limit = 20): ReviewTaskDTO[] {
    return this.deps.review.listTasks(limit).map(taskRowToDTO)
  }
}