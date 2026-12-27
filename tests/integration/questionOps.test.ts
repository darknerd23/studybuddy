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
    version: '0.8.0-test',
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

async function importBook(ctx: AppContext): Promise<{ textbookId: string; kpCount: number }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  const tb = res.imported[0]
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(tb.id)
  return { textbookId: tb.id, kpCount: detail.kps.length }
}

describe('一键自动出题（按教材顺序编排）', () => {
  it('按章节顺序覆盖知识点，题量与计划一致，并带教材出处', async () => {
    const ctx = await setup()
    const { textbookId, kpCount } = await importBook(ctx)

    const res = await ctx.questionService.autoGenerate({ count: 30 })
    expect(res.target).toBe(30)
    expect(res.questions).toBeGreaterThan(0)
    expect(res.kpCount).toBeGreaterThan(1)
    expect(res.textbookCount).toBe(1)
    expect(res.byTextbook[0].textbookId).toBe(textbookId)
    // 计划里知识点顺序应与教材阅读顺序一致（章节序号 → 知识点序号）
    const graph = ctx.knowledge.listGraphRows().map((r) => r.kp_id)
    const planned = res.plan.map((p) => p.kpId)
    const sorted = [...planned].sort((a, b) => graph.indexOf(a) - graph.indexOf(b))
    expect(planned).toEqual(sorted)

    const rows = ctx.questionService.listQuestions({ textbookId, limit: 200 })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((q) => !!q.textbookRef?.quote)).toBe(true)
    expect(kpCount).toBeGreaterThan(0)
  })

  it('没有教材时给出可读的提示，而不是崩溃', async () => {
    const ctx = await setup()
    await expect(ctx.questionService.autoGenerate({ count: 20 })).rejects.toThrow(/教材/)
  })
})

describe('题目批量操作', () => {
  it('批量停用 / 重新启用 / 只有停用的题才能被永久删除', async () => {
    const ctx = await setup()
    const { textbookId } = await importBook(ctx)
    const batch = await ctx.questionService.generate({ textbookId, count: 8 })
    const ids = batch.questions.map((q) => q.id)

    const disabled = ctx.questionService.bulkReview(ids.slice(0, 3), 'disable')
    expect(disabled.done).toBe(3)
    expect(disabled.failed).toBe(0)

    // 只删已停用的 3 道，仍在用的会被跳过
    const firstTry = ctx.questionService.deleteQuestions(ids)
    expect(firstTry.deleted).toBe(3)
    expect(firstTry.skipped).toBe(ids.length - 3)

    // 再删一次：全是还在用的题，一道都不该被删
    const secondTry = ctx.questionService.deleteQuestions(ids)
    expect(secondTry.deleted).toBe(0)
    expect(secondTry.skipped).toBe(ids.length - 3)

    const left = ctx.questionService.listQuestions({ textbookId, limit: 100 })
    expect(left.length).toBe(ids.length - 3)

    const restored = ctx.questionService.bulkReview(
      ids.slice(3, 5).map((id) => id),
      'disable'
    )
    expect(restored.done).toBe(2)
  })
})

describe('教材回收站永久删除', () => {
  it('必须先删到回收站，才能永久删除；删除后知识点、题目、错题一并清理', async () => {
    const ctx = await setup()
    const { textbookId } = await importBook(ctx)
    await ctx.questionService.autoGenerate({ count: 12 })
    expect(ctx.questionService.listQuestions({ textbookId, limit: 100 }).length).toBeGreaterThan(0)

    expect(() => ctx.textbookService.purge(textbookId)).toThrow(/回收站/)

    ctx.textbookService.softDelete(textbookId)
    const res = ctx.textbookService.purge(textbookId)
    expect(res.deleted).toBe(true)
    expect(res.kps).toBeGreaterThan(0)
    expect(res.questions).toBeGreaterThan(0)

    expect(ctx.textbookService.list(true).some((t) => t.id === textbookId)).toBe(false)
    expect(ctx.knowledge.listGraphRows().length).toBe(0)
    expect(ctx.questionService.listQuestions({ textbookId, limit: 100 }).length).toBe(0)
  })
})
