import { describe, expect, it } from 'vitest'
import {
  describeDue,
  initialWrongSchedule,
  scheduleFsrsCard,
  type FsrsPrevState,
  type ReviewRating
} from '../../src/main/services/fsrs'
import { dueCutoff, localDateKey } from '../../src/main/services/reviewService'

const memoryOf = (r: {
  stability: number
  difficulty: number
  scheduledDays: number
  reps: number
  lapses: number
  state: number
  dueAt: string
  lastReviewAt: string
  memoryStateJson: string
}): FsrsPrevState => ({
  stability: r.stability,
  difficulty: r.difficulty,
  scheduledDays: r.scheduledDays,
  reps: r.reps,
  lapses: r.lapses,
  state: r.state,
  dueAt: r.dueAt,
  lastReviewAt: r.lastReviewAt,
  memoryStateJson: r.memoryStateJson
})

describe('FSRS 调度封装', () => {
  const now = new Date('2026-12-25T10:00:00.000Z')

  it('新错题答错后进入短期学习：当天稍后再次到期', () => {
    const r = initialWrongSchedule(now)
    expect(r.state).toBeGreaterThan(0)
    expect(r.reps).toBe(1)
    expect(r.lapses).toBe(0)
    const diffMs = new Date(r.dueAt).getTime() - now.getTime()
    expect(diffMs).toBeGreaterThan(0)
    expect(diffMs).toBeLessThanOrEqual(60 * 60 * 1000)
    expect(JSON.parse(r.memoryStateJson).due).toBeTruthy()
  })

  it('答对后毕业到按天间隔：到期时间明显晚于当天，且记忆稳定性提升', () => {
    const wrong = initialWrongSchedule(now)
    const at = new Date(new Date(wrong.dueAt).getTime())
    const good = scheduleFsrsCard(memoryOf(wrong), 'good', at)
    expect(good.state).toBe(2)
    expect(good.reps).toBe(2)
    expect(good.stability).toBeGreaterThan(0)
    const delayMs = new Date(good.dueAt).getTime() - at.getTime()
    expect(delayMs).toBeGreaterThan(20 * 60 * 60 * 1000)
    expect(good.intervalDays).toBeGreaterThanOrEqual(1)
  })

  it('连续答对间隔逐渐拉长；再次答错会降低稳定性并增加遗忘次数', () => {
    let state: FsrsPrevState | null = null
    const ratings: ReviewRating[] = ['good', 'good', 'good', 'good']
    let cursor = now
    const intervals: number[] = []
    for (const rating of ratings) {
      const r = scheduleFsrsCard(state, rating, cursor)
      intervals.push(new Date(r.dueAt).getTime() - cursor.getTime())
      cursor = new Date(r.dueAt)
      state = memoryOf(r)
    }
    // 第一次可能是学习步骤（10 分钟），之后的间隔应递增
    expect(intervals[2]).toBeGreaterThan(intervals[1])
    expect(intervals[3]).toBeGreaterThan(intervals[2])
    const beforeLapse = state!
    const lapsed = scheduleFsrsCard(beforeLapse, 'again', cursor)
    expect(lapsed.lapses).toBe(beforeLapse.lapses + 1)
    expect(lapsed.stability).toBeLessThan(beforeLapse.stability)
    expect(lapsed.reps).toBe(beforeLapse.reps + 1)
  })

  it('损坏的 memory_state_json 能回退到按列重建，不抛异常', () => {
    const wrong = initialWrongSchedule(now)
    const broken = memoryOf({ ...wrong, memoryStateJson: '{bad json' })
    const r = scheduleFsrsCard(broken, 'good', new Date(new Date(wrong.dueAt).getTime()))
    expect(r.state).toBeGreaterThanOrEqual(1)
    expect(new Date(r.dueAt).getTime()).toBeGreaterThan(now.getTime())
  })

  it('到期提示文案可读', () => {
    const inMinutes = new Date(now.getTime() + 10 * 60_000).toISOString()
    const inDays = new Date(now.getTime() + 3 * 86_400_000).toISOString()
    expect(describeDue(inMinutes, now)).toContain('分钟后')
    expect(describeDue(inDays, now)).toBe('3 天后')
  })
})

describe('复习日期边界', () => {
  it('今日截止时间覆盖“今天结束”与“2 小时内”，临近午夜也不会漏掉当天卡片', () => {
    const day = new Date(2026, 11, 25, 10, 0, 0)
    const cutoffDay = dueCutoff(day)
    expect(cutoffDay.getHours()).toBe(23)
    expect(cutoffDay.getMinutes()).toBe(59)
    const lateNight = new Date(2026, 11, 25, 23, 55, 0)
    const cutoffLate = dueCutoff(lateNight)
    expect(cutoffLate.getTime()).toBeGreaterThan(lateNight.getTime() + 2 * 3600_000 - 1000)
  })

  it('本地日期键格式正确', () => {
    expect(localDateKey(new Date(2026, 0, 5, 8, 0, 0))).toBe('2026-01-05')
  })
})