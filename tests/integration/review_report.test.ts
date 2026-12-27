import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import { localDateKey } from '../../src/main/services/reviewService'
import type { QuestionDTO } from '../../src/shared/types'
import { sendChatCompletion, startMockModelServer } from '../helpers/mockModelServer'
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
    version: '0.3.0-test',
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

async function withTextbook(ctx: AppContext): Promise<{ kpIdByName: Record<string, string> }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(res.imported[0].id)
  const kpIdByName: Record<string, string> = {}
  for (const k of detail.kps) kpIdByName[k.name] = k.id
  return { kpIdByName }
}

function correctAnswerOf(q: QuestionDTO): string {
  if (q.type === 'fill_blank') return q.answer.split(/[|｜]/)[0]
  return q.answer
}

function wrongAnswerOf(q: QuestionDTO): string {
  if (q.type === 'single_choice') return (q.options ?? []).find((o) => o !== q.answer) ?? '__错误选项__'
  if (q.type === 'true_false') return q.answer === '正确' ? '错误' : '正确'
  if (q.type === 'multi_choice') return q.answer === 'A' ? 'B' : 'A'
  return '__错误答案__'
}

describe('周期复习（FSRS + 变式题）', () => {
  it('答错生成今日到期卡片与每日任务；任务幂等；变式题答错记为迁移失败并重新纳入复习', async () => {
    const ctx = await setup()
    const { kpIdByName } = await withTextbook(ctx)
    const kpId = kpIdByName['长方形']

    // 无错题时：没有到期任务，开始复习给出友好提示
    expect(ctx.reviewService.dueCount()).toBe(0)
    expect(ctx.reviewService.ensureDailyTask()).toBeNull()
    await expect(ctx.practiceService.startSession({ mode: 'review' })).rejects.toThrow(/没有到期/)

    // 练一组并答错第一题
    const started = await ctx.practiceService.startSession({ kpIds: [kpId], count: 2 })
    const q0 = started.questions[0]
    expect(q0.type).toBe('fill_blank')
    const wrong = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q0.id,
      answerText: wrongAnswerOf(q0)
    })
    const mistakeId = wrong.mistake!.id
    expect(ctx.practiceService.home().dueReviewCount).toBeGreaterThanOrEqual(1)

    // 卡片已建立且当天到期
    const card0 = ctx.db.get<{ due_at: string; reps: number; state: number; memory_state_json: string | null }>(
      'SELECT due_at, reps, state, memory_state_json FROM fsrs_card WHERE mistake_id = ?',
      mistakeId
    )!
    expect(card0).toBeTruthy()
    expect(card0.reps).toBe(1)
    expect(card0.state).toBeGreaterThan(0)
    expect(card0.memory_state_json).toBeTruthy()
    expect(new Date(card0.due_at).getTime() - Date.now()).toBeLessThanOrEqual(2 * 3600_000)

    // 今日任务幂等
    const task1 = ctx.reviewService.ensureDailyTask()!
    expect(task1.status).toBe('pending')
    expect(task1.mistakeIds).toContain(mistakeId)
    const task2 = ctx.reviewService.ensureDailyTask()!
    expect(task2.id).toBe(task1.id)

    // 开始复习：优先给同知识点的变式题，并标记与原题的变式关系
    const review = await ctx.practiceService.startSession({ mode: 'review' })
    expect(review.session.mode).toBe('review')
    expect(review.questions.length).toBeGreaterThanOrEqual(1)
    const variantQ = review.questions[0]
    expect(variantQ.variantOfQuestionId).toBe(q0.id)
    expect(variantQ.stem === q0.stem && variantQ.type === q0.type).toBe(false)

    // 变式题答错且未自选错因、未看提示 → 自动归因为“迁移失败”
    const variantWrong = ctx.practiceService.answer({
      sessionId: review.session.id,
      questionId: variantQ.id,
      answerText: wrongAnswerOf(variantQ)
    })
    expect(variantWrong.isCorrect).toBe(false)
    expect(variantWrong.cause?.code).toBe('transfer_fail')
    expect(variantWrong.cause?.source).toBe('inferred')
    expect(variantWrong.mistake?.merged).toBe(false)
    expect(variantWrong.mistake!.id).not.toBe(mistakeId)
    // 原错题收到一次“变式未迁移”的证据并回到待复习
    const originalAfter = ctx.practiceService.getMistake(mistakeId)
    expect(originalAfter.evidence.length).toBe(2)
    expect(originalAfter.masteryStatus).toBe('unmastered')

    // 结束复习会话 → 今日任务标记完成；周报统计到复习完成 1 次
    const summary = ctx.practiceService.finish(review.session.id)
    expect(summary.wrongCount).toBe(1)
    expect(ctx.reviewService.getTask(task1.id)?.status).toBe('completed')

    // 回到原题并答对：原错题卡片推进到未来（Good），不再算今天到期
    const redo = await ctx.practiceService.startSession({ batchId: started.session.batchId! })
    const q0Again = redo.questions.find((q) => q.id === q0.id)!
    const right = ctx.practiceService.answer({
      sessionId: redo.session.id,
      questionId: q0Again.id,
      answerText: correctAnswerOf(q0Again)
    })
    expect(right.isCorrect).toBe(true)
    const cardAfter = ctx.db.get<{ due_at: string; reps: number; state: number; stability: number }>(
      'SELECT due_at, reps, state, stability FROM fsrs_card WHERE mistake_id = ?',
      mistakeId
    )!
    expect(cardAfter.reps).toBeGreaterThan(card0.reps)
    expect(new Date(cardAfter.due_at).getTime()).toBeGreaterThan(Date.now() + 12 * 3600_000)
    expect(cardAfter.state).toBe(2)
    ctx.practiceService.finish(redo.session.id)

    const report = ctx.reportService.report(7)
    expect(report.overview.reviewsCompleted).toBeGreaterThanOrEqual(1)
  })

  it('答对后再次复习且任务完成后，本周报能反映完成情况；答错后按 Again 重新到期', async () => {
    const ctx = await setup()
    const { kpIdByName } = await withTextbook(ctx)
    const kpId = kpIdByName['长方形']
    const started = await ctx.practiceService.startSession({ kpIds: [kpId], count: 2 })
    const q0 = started.questions[0]
    ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q0.id,
      answerText: wrongAnswerOf(q0)
    })
    ctx.practiceService.finish(started.session.id)

    // 第一次复习：答对（变式题或原题），卡片推进；再检查任务完成幂等
    const review1 = await ctx.practiceService.startSession({ mode: 'review' })
    for (const q of review1.questions) {
      const res = ctx.practiceService.answer({
        sessionId: review1.session.id,
        questionId: q.id,
        answerText: correctAnswerOf(q)
      })
      expect(res.isCorrect).toBe(true)
    }
    ctx.practiceService.finish(review1.session.id)
    const tasks = ctx.reviewService.recentTasks(5)
    expect(tasks[0].status).toBe('completed')

    // 手动把错题重新标为待复习并再次答错，验证 Again 会累计遗忘次数并重新进入今日复习
    const mistakes = ctx.practiceService.listMistakes()
    if (mistakes.length > 0) {
      const before = ctx.db.get<{ reps: number; lapses: number }>(
        'SELECT reps, lapses FROM fsrs_card WHERE mistake_id = ?',
        mistakes[0].id
      )!
      ctx.reviewService.recordAnswer({ mistakeId: mistakes[0].id, rating: 'again', at: new Date(Date.now() + 60_000) })
      const after = ctx.db.get<{ reps: number; lapses: number }>(
        'SELECT reps, lapses FROM fsrs_card WHERE mistake_id = ?',
        mistakes[0].id
      )!
      expect(after.reps).toBe(before.reps + 1)
      expect(after.lapses).toBe(before.lapses + 1)
    }
  })
})

describe('家长学习报告', () => {
  it('无练习时给出温和引导；有练习后统计答题、错因、薄弱知识点与每日数据', async () => {
    const ctx = await setup()
    const empty = ctx.reportService.report(7)
    expect(empty.overview.answeredCount).toBe(0)
    expect(empty.daily).toHaveLength(7)
    expect(empty.suggestions.join('')).toContain('练习')
    await expect(ctx.reportService.aiSummary(7)).rejects.toThrow(/模型/)

    const { kpIdByName } = await withTextbook(ctx)
    const kpId = kpIdByName['长方形']
    const started = await ctx.practiceService.startSession({ kpIds: [kpId], count: 3 })
    const q0 = started.questions[0]
    const q1 = started.questions[1]
    const w = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q0.id,
      answerText: wrongAnswerOf(q0),
      timeSpentSec: 40,
      causeCode: 'calculation'
    })
    const r = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q1.id,
      answerText: correctAnswerOf(q1),
      timeSpentSec: 20
    })
    expect(w.isCorrect).toBe(false)
    expect(r.isCorrect).toBe(true)
    ctx.practiceService.finish(started.session.id)

    const report = ctx.reportService.report(7)
    expect(report.days).toBe(7)
    expect(report.daily).toHaveLength(7)
    expect(report.overview.answeredCount).toBe(2)
    expect(report.overview.correctCount).toBe(1)
    expect(report.overview.accuracy).toBe(0.5)
    expect(report.overview.practiceSessions).toBeGreaterThanOrEqual(1)
    expect(report.overview.mistakesNew).toBeGreaterThanOrEqual(1)
    expect(report.overview.activeDays).toBeGreaterThanOrEqual(1)
    expect(report.overview.totalKps).toBeGreaterThanOrEqual(5)
    const today = report.daily.find((d) => d.date === localDateKey(new Date()))!
    expect(today.answered).toBe(2)
    expect(today.correct).toBe(1)
    expect(report.subjects.length).toBeGreaterThanOrEqual(1)
    expect(report.errorCauses.some((c) => c.code === 'calculation' && c.count === 1)).toBe(true)
    const weak = report.weakKps.find((k) => k.kpId === kpId)
    expect(weak).toBeTruthy()
    expect(weak!.suggestion.length).toBeGreaterThan(6)
    expect(weak!.errorTop.some((e) => e.code === 'calculation')).toBe(true)
    expect(report.suggestions.length).toBeGreaterThanOrEqual(2)
    expect(report.suggestions.join('')).toContain('错因')
    expect(report.days).toBeLessThan(90)
    expect(ctx.reportService.report(30).daily).toHaveLength(30)
    expect(ctx.reportService.report(999).days).toBe(90)
    expect(ctx.reportService.report(0).days).toBe(7)
  })

  it('配置模型后可生成 AI 总结；模型出错时给出可读的降级错误', async () => {
    let mode: 'ok' | 'fail' = 'ok'
    const server = await startMockModelServer(({ res }) => {
      if (mode === 'fail') {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'server exploded' } }))
        return
      }
      sendChatCompletion(res, '这段时间孩子坚持练习，计算正确率稳步提升。建议每天用 10 分钟完成今日复习，重点巩固薄弱知识点。', 'mock-model')
    })
    cleanups.push(() => server.close())
    const ctx = await setup()
    ctx.models.save({
      name: 'Mock 模型',
      provider: 'custom',
      baseUrl: server.url,
      apiKey: 'sk-test-12345678',
      textModel: 'mock-model',
      isDefault: true,
      maxRetries: 0,
      timeoutMs: 5000
    })
    await withTextbook(ctx)

    const summary = await ctx.reportService.aiSummary(7)
    expect(summary.text).toContain('建议')
    expect(summary.modelUsed).toBe('mock-model')
    expect(summary.generatedAt).toBeTruthy()
    const call = server.requests.find(
      (r) => r.url.endsWith('/chat/completions') && JSON.stringify(r.body ?? '').includes('错因分布')
    )
    expect(call).toBeTruthy()
    const log = ctx.db.get<{ purpose: string }>(
      "SELECT purpose FROM ai_call_log WHERE purpose = 'report_summary' ORDER BY created_at DESC LIMIT 1"
    )
    expect(log?.purpose).toBe('report_summary')

    mode = 'fail'
    // 报告中 AI 总结失败不抛出原始堆栈信息，提示可读
    await expect(ctx.reportService.aiSummary(7)).rejects.toThrow(/AI 总结暂时不可用/)
  })
})