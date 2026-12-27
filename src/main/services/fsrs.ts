import { createEmptyCard, fsrs, generatorParameters, Rating, type Card, type Grade } from 'ts-fsrs'

/** 复习评分：忘记 / 困难 / 良好 / 简单 */
export type ReviewRating = 'again' | 'hard' | 'good' | 'easy'

export interface FsrsPrevState {
  stability: number
  difficulty: number
  scheduledDays: number
  reps: number
  lapses: number
  state: number
  dueAt: string
  lastReviewAt: string | null
  memoryStateJson: string | null
}

export interface FsrsScheduleResult {
  stability: number
  difficulty: number
  elapsedDays: number
  scheduledDays: number
  reps: number
  lapses: number
  state: number
  dueAt: string
  lastReviewAt: string
  /** 完整卡片状态（含学习步骤），存库后下次可无损恢复 */
  memoryStateJson: string
  /** 距离下次复习的天数（向上取整，仅展示用） */
  intervalDays: number
}

// 关闭随机抖动保证同一输入调度结果可重复；学习/重学步骤各保留 10 分钟，让“答错当天可再复习、答对后进入按天间隔”
const scheduler = fsrs(
  generatorParameters({
    enable_fuzz: false,
    enable_short_term: true,
    learning_steps: ['10m'],
    relearning_steps: ['10m'],
    maximum_interval: 180,
    request_retention: 0.9
  })
)

const RATING_MAP: Record<ReviewRating, Grade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy
}

function restoreCard(prev: FsrsPrevState): Card {
  if (prev.memoryStateJson) {
    try {
      const parsed = JSON.parse(prev.memoryStateJson) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && 'due' in parsed) {
        return {
          ...(parsed as unknown as Card),
          due: new Date(String(parsed.due)),
          last_review: parsed.last_review ? new Date(String(parsed.last_review)) : undefined
        }
      }
    } catch {
      // 状态 JSON 损坏时退回到按列重建
    }
  }
  return {
    due: new Date(prev.dueAt),
    stability: prev.stability,
    difficulty: prev.difficulty,
    elapsed_days: 0,
    scheduled_days: prev.scheduledDays,
    reps: prev.reps,
    lapses: prev.lapses,
    learning_steps: 0,
    state: prev.state,
    last_review: prev.lastReviewAt ? new Date(prev.lastReviewAt) : undefined
  } as Card
}

/** 根据 FSRS 算法计算下一次复习时间；prev 为 null 表示新卡片 */
export function scheduleFsrsCard(prev: FsrsPrevState | null, rating: ReviewRating, now: Date): FsrsScheduleResult {
  const nowDate = new Date(now.getTime())
  const base: Card = prev ? restoreCard(prev) : createEmptyCard(nowDate)
  const result = scheduler.next(base, nowDate, RATING_MAP[rating])
  const card = result.card
  const dueMs = card.due.getTime() - nowDate.getTime()
  return {
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: (card as unknown as { elapsed_days?: number }).elapsed_days ?? 0,
    scheduledDays: card.scheduled_days,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    dueAt: card.due.toISOString(),
    lastReviewAt: nowDate.toISOString(),
    memoryStateJson: JSON.stringify(card),
    intervalDays: Math.max(0, Math.ceil(dueMs / 86_400_000))
  }
}

/** 把新卡片初始化为“答错立即进入当天复习”的状态（新错题首次入库时调用） */
export function initialWrongSchedule(now: Date): FsrsScheduleResult {
  return scheduleFsrsCard(null, 'again', now)
}

/** 复习日期展示：今天/明天/N 天后 */
export function describeDue(dueAt: string, now: Date = new Date()): string {
  const diffMs = new Date(dueAt).getTime() - now.getTime()
  if (diffMs <= 0) return '现在'
  const hours = diffMs / 3_600_000
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟后`
  if (hours < 24) return `${Math.round(hours)} 小时后`
  return `${Math.round(hours / 24)} 天后`
}