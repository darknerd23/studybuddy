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

async function withTextbook(ctx: AppContext): Promise<{ kpIds: string[] }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(res.imported[0].id)
  return { kpIds: detail.kps.map((k) => k.id) }
}

function wrongAnswerOf(q: QuestionDTO): string {
  if (q.type === 'single_choice') return (q.options ?? []).find((o) => o !== q.answer) ?? '__错的__'
  if (q.type === 'true_false') return q.answer === '正确' ? '错误' : '正确'
  if (q.type === 'multi_choice') return q.answer === 'A' ? 'B' : 'A'
  return q.answer === '__错误答案__' ? '__错误答案2__' : '__错误答案__'
}

/** 做错若干题，制造错题 */
async function makeMistakes(ctx: AppContext): Promise<{ kpId: string; mistakeIds: string[] }> {
  const started = await ctx.practiceService.startSession({ count: 6 })
  const answered = new Set<string>()
  for (const q of started.questions) {
    if (answered.has(q.id)) continue
    answered.add(q.id)
    ctx.practiceService.answer({ sessionId: started.session.id, questionId: q.id, answerText: wrongAnswerOf(q) })
    if (answered.size >= 4) break
  }
  const rows = ctx.practiceService.listMistakes()
  return { kpId: rows[0].kpId!, mistakeIds: rows.map((m) => m.id) }
}

describe('错题按知识点聚类', () => {
  it('按知识点分组：条数、状态分布、累计次数、错因排行都对得上', async () => {
    const ctx = await setup()
    await withTextbook(ctx)
    await makeMistakes(ctx)

    const groups = ctx.practiceService.mistakeGroups({})
    const rows = ctx.practiceService.listMistakes()
    expect(groups.length).toBeGreaterThan(0)
    expect(groups.reduce((s, g) => s + g.total, 0)).toBe(rows.length)
    expect(groups.reduce((s, g) => s + g.mistakeIds.length, 0)).toBe(rows.length)

    const allKpIds = [...new Set(rows.map((m) => m.kpId))]
    expect(groups.map((g) => g.kpId).filter(Boolean).sort()).toEqual(allKpIds.sort())

    const g0 = groups[0]
    expect(g0.kpName.length).toBeGreaterThan(0)
    expect(g0.unmastered + g0.needsReview + g0.mastered).toBe(g0.total)
    expect(g0.occurrenceTotal).toBeGreaterThanOrEqual(g0.total)
    expect(g0.sampleStem.length).toBeGreaterThan(2)
    // 待复习多的组排前面
    for (let i = 1; i < groups.length; i++) {
      expect(groups[i - 1].unmastered).toBeGreaterThanOrEqual(groups[i].unmastered)
    }
  })

  it('按知识点复习：只从这一组知识点里出题', async () => {
    const ctx = await setup()
    await withTextbook(ctx)
    const { kpId } = await makeMistakes(ctx)

    const session = await ctx.practiceService.startSession({ mode: 'mistake', count: 5, mistakeKpIds: [kpId] })
    expect(session.session.mode).toBe('mistake')
    expect(session.questions.length).toBeGreaterThan(0)
    expect(session.questions.every((q) => q.kpId === kpId)).toBe(true)
  })

  it('按知识点复习：知识点下没有错题时给出明确提示', async () => {
    const ctx = await setup()
    const { kpIds } = await withTextbook(ctx)
    await makeMistakes(ctx)
    // 找一个没有错题的知识点
    const mistakeKpIds = new Set(ctx.practiceService.listMistakes().map((m) => m.kpId))
    const emptyKp = kpIds.find((id) => !mistakeKpIds.has(id))
    expect(emptyKp).toBeTruthy()
    await expect(
      ctx.practiceService.startSession({ mode: 'mistake', count: 5, mistakeKpIds: [emptyKp!] })
    ).rejects.toThrow(/没有需要复习的错题/)
  })
})
