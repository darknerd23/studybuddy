import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import type { OcrEngine, OcrResult } from '../../src/main/ocr/ocrAdapter'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import type { ImageInspector, ImageProbeResult } from '../../src/main/services/imageQuality'
import type { QuestionDTO } from '../../src/shared/types'
import { makeTmpDir } from '../helpers/tmp'

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

const goodInspector: ImageInspector = {
  async probe(): Promise<ImageProbeResult> {
    return { width: 1600, height: 1200, meanLuma: 150, blurScore: 230, glareRatio: 0.01, dhash: 'a5b6c7d8e9f0a1b2' }
  }
}

const fakeOcr: OcrEngine = {
  async recognize(): Promise<OcrResult> {
    return { text: '1. 下面哪个图形是长方形？', confidence: 90 }
  },
  async terminate(): Promise<void> {
    // no-op
  }
}

function wrongAnswerOf(q: QuestionDTO): string {
  if (q.type === 'single_choice') return (q.options ?? []).find((o) => o !== q.answer) ?? '__错误选项__'
  if (q.type === 'true_false') return q.answer === '正确' ? '错误' : '正确'
  if (q.type === 'multi_choice') return q.answer === 'A' ? 'B' : 'A'
  return '__错误答案__'
}

function rightAnswerOf(q: QuestionDTO): string {
  if (q.type === 'fill_blank') return q.answer.split(/[|｜]/)[0]
  return q.answer
}

async function setup(): Promise<{ ctx: AppContext; kps: { id: string; name: string }[] }> {
  const tmp = makeTmpDir()
  cleanups.push(tmp.cleanup)
  const ctx = await createAppContext({
    rootDir: tmp.dir,
    secretStore: new Base64TestSecretStore(),
    version: '0.4.0-test',
    stage: 'test',
    enableOcr: false,
    ocrEngine: fakeOcr,
    imageInspector: goodInspector,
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
  const imported = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  await ctx.queue.whenIdle()
  const kps = ctx.textbookService
    .getDetail(imported.imported[0].id)
    .kps.map((k) => ({ id: k.id, name: k.name }))
  return { ctx, kps }
}

describe('薄弱点分析（7 / 30 / 90 天窗口）', () => {
  it('无练习记录时给出空榜单与通用计划；练习与作业错题后综合排序、保留快照、可生成专项复习', async () => {
    const { ctx, kps } = await setup()
    const kpA = kps[0]
    const kpB = kps[1]

    // 空数据
    const empty = ctx.weaknessService.report(7)
    expect(empty.windowDays).toBe(7)
    expect(empty.ranking).toEqual([])
    expect(empty.overview).toMatchObject({ answeredCount: 0, totalWrong: 0, accuracy: 0, activeKps: 0, weakKps: 0 })
    expect(empty.plan.steps).toHaveLength(4)
    expect(empty.plan.focusKpNames).toEqual([])
    expect(empty.plan.dailyMinutes).toBe(10)
    expect(empty.snapshotId).toBeTruthy()

    // 知识点 A：连错 2 题
    const sessionA = await ctx.practiceService.startSession({ kpIds: [kpA.id], count: 2 })
    for (const q of sessionA.questions) {
      ctx.practiceService.answer({ sessionId: sessionA.session.id, questionId: q.id, answerText: wrongAnswerOf(q) })
    }
    ctx.practiceService.finish(sessionA.session.id)

    // 知识点 B：一对一错
    const sessionB = await ctx.practiceService.startSession({ kpIds: [kpB.id], count: 2 })
    ctx.practiceService.answer({
      sessionId: sessionB.session.id,
      questionId: sessionB.questions[0].id,
      answerText: rightAnswerOf(sessionB.questions[0])
    })
    ctx.practiceService.answer({
      sessionId: sessionB.session.id,
      questionId: sessionB.questions[1].id,
      answerText: wrongAnswerOf(sessionB.questions[1])
    })
    ctx.practiceService.finish(sessionB.session.id)

    // 作业错题：家长确认一道作业题做错并归到知识点 B（homeworkWrongCount +1，且不重复计入 answered）
    const tmpPhoto = makeTmpDir()
    cleanups.push(tmpPhoto.cleanup)
    const photoPath = join(tmpPhoto.dir, 'hw.png')
    writeFileSync(photoPath, 'weakness-homework-photo-bytes')
    const batch = await ctx.homeworkService.importFromPaths({ paths: [photoPath] })
    await ctx.queue.whenIdle()
    const detail = ctx.homeworkService.getBatch(batch.batch.id)
    expect(detail.pages[0].questions).toHaveLength(1)
    ctx.homeworkService.reviewQuestion({
      questionId: detail.pages[0].questions[0].id,
      action: 'approve',
      isCorrect: false,
      kpId: kpB.id,
      causeCode: 'calculation'
    })

    const report = ctx.weaknessService.report(7)
    expect(report.ranking.length).toBeGreaterThanOrEqual(2)
    // A 连错两题且正确率 0、掌握度更低，应排在 B 之前
    expect(report.ranking[0].kpId).toBe(kpA.id)
    const itemA = report.ranking[0]
    expect(itemA.name).toBe(kpA.name)
    expect(itemA.wrongCount).toBe(2)
    expect(itemA.totalCount).toBe(2)
    expect(itemA.accuracy).toBe(0)
    expect(itemA.homeworkWrongCount).toBe(0)
    expect(itemA.masteryLevel).toBe('weak')
    expect(itemA.topCause).not.toBeNull()
    expect(itemA.errorTop.length).toBeGreaterThanOrEqual(1)
    expect(itemA.suggestion.length).toBeGreaterThan(5)
    expect(itemA.trend.currentAccuracy).toBe(0)
    expect(typeof itemA.trend.delta).toBe('number')
    expect(itemA.score).toBeGreaterThan(0)
    expect(itemA.textbookTitle).toBeTruthy()

    const itemB = report.ranking.find((r) => r.kpId === kpB.id)!
    expect(itemB).toBeTruthy()
    expect(itemB.totalCount).toBe(2)
    expect(itemB.accuracy).toBe(0.5)
    expect(itemB.homeworkWrongCount).toBe(1)
    expect(itemB.wrongCount).toBe(2)
    // 作业错因也进入错因统计
    expect(itemB.errorTop.some((c) => c.code === 'calculation')).toBe(true)

    // 总览：answered 只统计练习作答；总错题 = 榜单各知识点错题之和
    expect(report.overview.answeredCount).toBe(4)
    expect(report.overview.accuracy).toBeCloseTo(0.25, 2)
    expect(report.overview.activeKps).toBe(2)
    expect(report.overview.weakKps).toBeGreaterThanOrEqual(1)
    expect(report.overview.totalWrong).toBe(report.ranking.reduce((acc, r) => acc + r.wrongCount, 0))
    expect(report.overview.totalWrong).toBe(4)

    // 计划与快照
    expect(report.plan.steps).toHaveLength(4)
    expect(report.plan.focusKpNames[0]).toBe(kpA.name)
    // 只有 2 个薄弱知识点时建议每天 10 分钟；3 个及以上建议 15 分钟
    expect(report.plan.dailyMinutes).toBe(10)
    const snapshot = ctx.weaknessService.latestSnapshot(7)
    expect(snapshot?.id).toBe(report.snapshotId)
    expect(snapshot?.ranking.length).toBe(report.ranking.length)
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM weakness_analysis_snapshot WHERE window_days = 7')?.c).toBe(2)

    // 30 天与 90 天窗口：同一批数据依然可见，窗口越大统计口径独立保存
    const report30 = ctx.weaknessService.report(30)
    expect(report30.windowDays).toBe(30)
    expect(report30.ranking.find((r) => r.kpId === kpA.id)?.wrongCount).toBe(2)
    const report90 = ctx.weaknessService.report(90)
    expect(report90.windowDays).toBe(90)
    expect(ctx.weaknessService.latestSnapshot(90)?.id).toBe(report90.snapshotId)
    // 非标准窗口回退到 7 天
    expect(ctx.weaknessService.report(13).windowDays).toBe(7)

    // 一键专项复习：为薄弱知识点生成练习会话（孩子打开“开始学习”可续练）
    const review = await ctx.practiceService.startSession({ kpIds: [kpA.id, kpB.id], count: 4 })
    expect(review.session.mode).toBe('practice')
    expect(review.questions.length).toBeGreaterThanOrEqual(2)
    expect(review.questions.every((q) => q.kpId === kpA.id || q.kpId === kpB.id)).toBe(true)
    expect(ctx.practiceService.home().activeSession?.id).toBe(review.session.id)
  })
})