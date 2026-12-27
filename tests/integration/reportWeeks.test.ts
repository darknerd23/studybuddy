import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import type { QuestionDTO } from '../../src/shared/types'
import { makeTmpDir } from '../helpers/tmp'

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function setup(): Promise<AppContext> {
  const tmp = makeTmpDir()
  cleanups.push(tmp.cleanup)
  const ctx = await createAppContext({
    rootDir: tmp.dir,
    secretStore: new Base64TestSecretStore(),
    version: '0.9.0-test',
    stage: 'test',
    enableOcr: false,
    consoleLog: false,
    queuePollMs: 10
  })
  cleanups.push(async () => {
    try {
      ctx.markCleanExit()
    } catch {
      // 已关闭
    }
    await ctx.close()
  })
  return ctx
}

function correctAnswerOf(q: QuestionDTO): string {
  if (q.type === 'fill_blank') return q.answer.split(/[|｜]/)[0]
  return q.answer
}

describe('报告 · 每周对比', () => {
  it('没有数据时也给出 8 周骨架和一句提醒', async () => {
    const ctx = await setup()
    const report = ctx.reportService.report(7)
    expect(report.weeks).toHaveLength(8)
    expect(report.weeks.every((w) => w.answered === 0)).toBe(true)
    expect(report.weeks[report.weeks.length - 1].label).toBe('本周')
    expect(report.weekNote).toMatch(/还没有练习记录|没有练习记录/)
    // 周一起算：weekEnd 与 weekStart 相差 6 天
    const last = report.weeks[report.weeks.length - 1]
    const diffDays = Math.round((new Date(last.weekEnd).getTime() - new Date(last.weekStart).getTime()) / 86400000)
    expect(diffDays).toBe(6)
    expect(new Date(last.weekStart).getDay()).toBe(1)
  })

  it('答题后本周有数据，环比与本周总结能对上', async () => {
    const ctx = await setup()
    const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await ctx.queue.whenIdle()
    const started = await ctx.practiceService.startSession({ count: 4 })
    const seen = new Set<string>()
    for (const q of started.questions) {
      if (seen.has(q.id)) continue
      seen.add(q.id)
      ctx.practiceService.answer({ sessionId: started.session.id, questionId: q.id, answerText: correctAnswerOf(q) })
      if (seen.size >= 3) break
    }

    const report = ctx.reportService.report(7)
    const thisWeek = report.weeks[report.weeks.length - 1]
    const lastWeek = report.weeks[report.weeks.length - 2]
    expect(thisWeek.answered).toBeGreaterThanOrEqual(1)
    expect(thisWeek.activeDays).toBeGreaterThanOrEqual(1)
    expect(thisWeek.accuracy).toBeGreaterThan(0)
    expect(lastWeek.answered).toBe(0)
    expect(thisWeek.answeredDelta).toBe(thisWeek.answered - lastWeek.answered)
    expect(report.weekNote).toContain(`本周已练 ${thisWeek.answered} 题`)
    expect(res.imported.length).toBe(1)
  })
})
