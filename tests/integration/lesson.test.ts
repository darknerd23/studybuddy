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

async function importBook(ctx: AppContext): Promise<{ textbookId: string; kpIds: string[] }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  const tb = res.imported[0]
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(tb.id)
  return { textbookId: tb.id, kpIds: detail.kps.map((k) => k.id) }
}

describe('读一读 · 记一记', () => {
  it('没有模型时也能生成合规讲解（本地降级），并带教材出处', async () => {
    const ctx = await setup()
    const { kpIds } = await importBook(ctx)
    const kpId = kpIds[0]

    const lesson = await ctx.lessonService.lesson(kpId)
    expect(lesson.kpId).toBe(kpId)
    expect(lesson.summary.length).toBeGreaterThan(4)
    expect(lesson.source).toBe('local')
    expect(lesson.cards.length).toBeGreaterThan(0)
    expect(lesson.cards.length).toBeLessThanOrEqual(8)
    for (const card of lesson.cards) {
      expect(card.front.trim()).not.toEqual('')
      expect(card.back.trim()).not.toEqual('')
    }

    // 讲解缓存：第二次读取命中缓存，内容一致
    const again = await ctx.lessonService.lesson(kpId)
    expect(again.summary).toBe(lesson.summary)

    const overview = ctx.lessonService.overview()
    expect(overview.lessonCount).toBe(1)
    expect(overview.items.find((i) => i.kpId === kpId)?.hasLesson).toBe(true)
  })

  it('新卡进入到期队列，记住后按盒子间隔推迟，忘记后当天还要再来', async () => {
    const ctx = await setup()
    const { kpIds } = await importBook(ctx)
    const kpId = kpIds[0]
    await ctx.lessonService.lesson(kpId)

    const due = ctx.lessonService.dueCards({ kpId })
    expect(due.length).toBeGreaterThan(0)
    const card = due[0]

    const remembered = ctx.lessonService.reviewCard({ kpId, cardId: card.cardId, remembered: true })
    expect(remembered.box).toBe(1)
    expect(remembered.nextLabel).toContain('天')

    const afterRemember = ctx.lessonService.dueCards({}).filter((c) => c.cardId === card.cardId)
    expect(afterRemember).toEqual([])

    const forgot = ctx.lessonService.reviewCard({ kpId, cardId: card.cardId, remembered: false })
    expect(forgot.box).toBe(0)
    // 忘记后 10 分钟再来：此刻还没到期，但很快会重新进队列
    expect(forgot.nextLabel).toContain('10 分钟')
    const dueAt = new Date(forgot.dueAt).getTime() - Date.now()
    expect(dueAt).toBeGreaterThan(9 * 60 * 1000)
    expect(dueAt).toBeLessThanOrEqual(10 * 60 * 1000 + 5000)
  })

  it('换一种讲法会重新生成；清空讲解后回到未生成状态但不伤知识点', async () => {
    const ctx = await setup()
    const { kpIds } = await importBook(ctx)
    const kpId = kpIds[0]

    await ctx.lessonService.lesson(kpId)
    const refreshed = await ctx.lessonService.lesson(kpId, true)
    expect(refreshed.kpId).toBe(kpId)

    ctx.lessonService.clear(kpId)
    const item = ctx.lessonService.overview().items.find((i) => i.kpId === kpId)
    expect(item?.hasLesson).toBe(false)
    expect(item?.cardCount).toBe(0)
    // 清空讲解只影响讲解/卡片，知识点本身还在
    expect(ctx.knowledge.listGraphRows().length).toBeGreaterThan(0)
  })
})
