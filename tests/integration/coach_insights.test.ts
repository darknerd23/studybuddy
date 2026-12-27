import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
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
    version: '0.7.0-test',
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

/** 导入样例教材并练一组题，返回第一道题与知识点 id（追问记录必须有真实题目才能复盘） */
async function prepare(ctx: AppContext): Promise<{ kpId: string; questionId: string; sessionId: string }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(res.imported[0].id)
  const kp = detail.kps.find((k) => k.name.includes('长方形')) ?? detail.kps[0]
  const started = await ctx.practiceService.startSession({ kpIds: [kp.id], count: 2 })
  return { kpId: kp.id, questionId: started.questions[0].id, sessionId: started.session.id }
}

describe('追问沉淀：管理端能看到学生到底卡在哪一步', () => {
  it('追问记录落库，索要答案单独计数，按知识点排行', async () => {
    const ctx = await setup()
    const { kpId, questionId, sessionId } = await prepare(ctx)

    const blocked = await ctx.coachService.ask({ sessionId, questionId, message: '直接告诉我答案' })
    expect(blocked.blocked).toBe(true)
    // 没配模型 → 第二次走离线引导，但也必须留痕
    const offline = await ctx.coachService.ask({ sessionId, questionId, message: '为什么要这么算？' })
    expect(offline.offline).toBe(true)

    const rows = ctx.db.all<{ demand_answer: number; kp_id: string }>(
      'SELECT demand_answer, kp_id FROM coach_log ORDER BY created_at ASC'
    )
    expect(rows).toHaveLength(2)
    expect(rows[0].kp_id).toBe(kpId)
    expect(rows[0].demand_answer).toBe(1)
    expect(rows[1].demand_answer).toBe(0)

    const insight = ctx.coachService.insights(7)
    expect(insight.totals.asks).toBe(2)
    expect(insight.totals.questions).toBe(1)
    expect(insight.totals.answerDemands).toBe(1)
    expect(insight.totals.offline).toBe(1)
    expect(insight.byKp[0].kpId).toBe(kpId)
    expect(insight.byKp[0].asks).toBe(2)
    expect(insight.recent).toHaveLength(2)
    expect(insight.recent[0].questionStem).toBeTruthy()
    expect(insight.tips.join('\n')).toMatch(/直接要答案|铺垫/)
  })

  it('没有追问时统计为空但不报错，并提示追问入口', async () => {
    const ctx = await setup()
    const insight = ctx.coachService.insights(7)
    expect(insight.totals.asks).toBe(0)
    expect(insight.byKp).toEqual([])
    expect(insight.recent).toEqual([])
    expect(insight.tips[0]).toContain('问问教练')
  })
})

describe('报告口径随学段变化（不再默认小学管理员）', () => {
  it('小学教材 → kid 口径，“学生”措辞；追问次数进入建议', async () => {
    const ctx = await setup()
    const { questionId, sessionId } = await prepare(ctx)
    await ctx.coachService.ask({ sessionId, questionId, message: '直接告诉我答案' })

    const report = ctx.reportService.report(7)
    expect(report.uiMode).toBe('kid')
    expect(report.suggestions.join('\n')).toContain('学生')
    expect(report.suggestions.join('\n')).toMatch(/追问了 1 次/)
  })

  it('研究生阶段教材 → adult 口径，措辞换成“你”，学习建议不再说学生', async () => {
    const ctx = await setup()
    await prepare(ctx)
    ctx.db.run("UPDATE knowledge_point SET stage = 'graduate'")
    ctx.db.run("UPDATE textbook SET stage = 'graduate'")

    const report = ctx.reportService.report(7)
    expect(report.uiMode).toBe('adult')
    const text = report.suggestions.join('\n')
    expect(text).not.toContain('学生')
    expect(report.weakKps.every((k) => !k.suggestion.includes('学生'))).toBe(true)
  })
})
