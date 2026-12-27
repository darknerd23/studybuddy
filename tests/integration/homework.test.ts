import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import type { OcrEngine, OcrResult } from '../../src/main/ocr/ocrAdapter'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import type { ImageInspector, ImageProbeResult } from '../../src/main/services/imageQuality'
import type { CauseCode } from '../../src/shared/enums'
import { sendChatCompletion, startMockModelServer } from '../helpers/mockModelServer'
import { makeTmpDir } from '../helpers/tmp'

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

/** 照片质量替身：路径含 blurr → 模糊且过暗；含 dark → 过暗 + 反光；其余合格 */
class FakeInspector implements ImageInspector {
  async probe(filePath: string): Promise<ImageProbeResult> {
    // 导入时照片会被复制成随机文件名，测试替身按文件内容里的标记判断画质
    const content = readFileSync(filePath, 'utf8')
    if (content.includes('blurr')) {
      return { width: 1600, height: 1200, meanLuma: 30, blurScore: 6, glareRatio: 0.02, dhash: 'aa11bb22cc33dd44' }
    }
    if (content.includes('dark')) {
      return { width: 1600, height: 1200, meanLuma: 28, blurScore: 180, glareRatio: 0.3, dhash: '1122334455667788' }
    }
    return { width: 1600, height: 1200, meanLuma: 150, blurScore: 240, glareRatio: 0.02, dhash: 'a5b6c7d8e9f0a1b2' }
  }
}

class FakeOcr implements OcrEngine {
  calls = 0
  mode: 'ok' | 'fail' | 'empty' = 'ok'
  text = '1. 下面哪个图形是长方形？\n2. 计算 3+4 等于多少？\n3. 判断：正方形有四个角。'
  confidence = 92
  async recognize(_input: Buffer | string): Promise<OcrResult> {
    this.calls += 1
    if (this.mode === 'fail') throw new Error('OCR 引擎异常')
    if (this.mode === 'empty') return { text: '   ', confidence: 10 }
    return { text: this.text, confidence: this.confidence }
  }
  async terminate(): Promise<void> {
    // no-op
  }
}

interface Harness {
  ctx: AppContext
  ocr: FakeOcr
  photoDir: string
  kpIdByName: Record<string, string>
  makePhoto: (name: string, content?: string) => string
}

async function setup(): Promise<Harness> {
  const tmp = makeTmpDir()
  cleanups.push(tmp.cleanup)
  const projectTmp = makeTmpDir()
  cleanups.push(projectTmp.cleanup)
  const ocr = new FakeOcr()
  const ctx = await createAppContext({
    rootDir: tmp.dir,
    secretStore: new Base64TestSecretStore(),
    version: '0.4.0-test',
    stage: 'test',
    enableOcr: false,
    ocrEngine: ocr,
    imageInspector: new FakeInspector(),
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
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(res.imported[0].id)
  const kpIdByName: Record<string, string> = {}
  for (const k of detail.kps) kpIdByName[k.name] = k.id
  let seq = 0
  const makePhoto = (name: string, content?: string): string => {
    seq += 1
    const p = join(projectTmp.dir, name)
    writeFileSync(p, content ?? `fake-image-bytes-${name}-${seq}`)
    return p
  }
  return { ctx, ocr, photoDir: projectTmp.dir, kpIdByName, makePhoto }
}

describe('作业照片分析（质量检测 / OCR / 置信度路由 / 家长审核 / 去重合并）', () => {
  it('未配置模型：本地规则拆分全部待家长审核，不自动进错题本；家长确认后入库，跨批次同题合并去重', async () => {
    const { ctx, ocr, kpIdByName, makePhoto } = await setup()
    const kpRect = kpIdByName['长方形']
    const p1 = makePhoto('page1.png')
    const p2 = makePhoto('page2.png')

    const first = await ctx.homeworkService.importFromPaths({ paths: [p1, p2], title: '周末数学作业', subject: 'math', grade: 2 })
    expect(first.imported).toBe(2)
    expect(first.skipped).toEqual([])
    expect(first.batch.status).toBe('processing')
    await ctx.queue.whenIdle()

    // 同一张照片再次上传：按文件哈希去重
    await expect(ctx.homeworkService.importFromPaths({ paths: [p1] })).rejects.toThrow(/已经上传过/)

    const detail = ctx.homeworkService.getBatch(first.batch.id)
    expect(detail.status).toBe('completed')
    expect(detail.pages).toHaveLength(2)
    expect(detail.pages.every((p) => p.recognitionStatus === 'recognized' && p.quality?.passed)).toBe(true)
    expect(ocr.calls).toBe(2)
    expect(detail.grading?.engine).toBe('ocr-rule')
    expect(detail.grading?.warnings.some((w) => w.includes('未配置 AI 模型'))).toBe(true)
    const questions = detail.pages.flatMap((p) => p.questions)
    expect(questions).toHaveLength(6)
    // 本地规则不判断对错，置信度低 → 全部待家长审核，错题本为空
    expect(questions.every((q) => q.reviewStatus === 'pending_parent' && q.isCorrect === null)).toBe(true)
    expect(questions.some((q) => q.kpId === kpRect)).toBe(true)
    expect(ctx.practiceService.listMistakes({})).toHaveLength(0)
    expect(detail.pendingCount).toBe(6)

    // 家长确认第 1 题做错 → 收录错题（来源 homework，家长已确认）
    const q0 = questions[0]
    const approved = ctx.homeworkService.reviewQuestion({
      questionId: q0.id,
      action: 'approve',
      isCorrect: false,
      kpId: kpRect,
      causeCode: 'method_missing' as CauseCode,
      studentAnswer: '不会写',
      reason: '家长核对为做错'
    })
    expect(approved.reviewStatus).toBe('approved')
    expect(approved.isCorrect).toBe(false)
    expect(approved.mistakeId).toBeTruthy()
    expect(approved.kpId).toBe(kpRect)
    let mistakes = ctx.practiceService.listMistakes({})
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0]).toMatchObject({ source: 'homework', reviewStatus: 'approved', causeCode: 'method_missing', occurrenceCount: 1 })
    expect(ctx.reviewService.dueCount()).toBeGreaterThanOrEqual(1)

    // 未先确认对错直接通过 → 拒绝并提示
    const q1 = questions[1]
    expect(() => ctx.homeworkService.reviewQuestion({ questionId: q1.id, action: 'approve' })).toThrow(/确认这道题/)
    // 家长标记为答对 → 通过且不产生错题
    const right = ctx.homeworkService.reviewQuestion({ questionId: q1.id, action: 'approve', isCorrect: true })
    expect(right.reviewStatus).toBe('approved')
    expect(right.mistakeId).toBeNull()
    // 家长忽略 → rejected，不产生错题
    const q2 = questions[2]
    const rejected = ctx.homeworkService.reviewQuestion({ questionId: q2.id, action: 'reject', reason: '识别有误' })
    expect(rejected.reviewStatus).toBe('rejected')

    // 第二个批次：同样的题目内容，家长确认做错 → 合并进已有错题，不重复堆积
    const p3 = makePhoto('page3.png')
    const second = await ctx.homeworkService.importFromPaths({ paths: [p3] })
    await ctx.queue.whenIdle()
    const detail2 = ctx.homeworkService.getBatch(second.batch.id)
    const q2first = detail2.pages[0].questions[0]
    const approved2 = ctx.homeworkService.reviewQuestion({
      questionId: q2first.id,
      action: 'approve',
      isCorrect: false,
      kpId: kpRect,
      causeCode: 'careless' as CauseCode
    })
    expect(approved2.mistakeId).toBe(approved.mistakeId)
    mistakes = ctx.practiceService.listMistakes({})
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0].occurrenceCount).toBe(2)
    expect(mistakes[0].causeCodes).toEqual(expect.arrayContaining(['method_missing', 'careless']))

    // 再次批准同一题不重复累加
    ctx.homeworkService.reviewQuestion({ questionId: q2first.id, action: 'approve', isCorrect: false, kpId: kpRect })
    expect(ctx.practiceService.listMistakes({})[0].occurrenceCount).toBe(2)

    // 列表汇总
    const list = ctx.homeworkService.listBatches()
    expect(list).toHaveLength(2)
    expect(list[0].id).toBe(second.batch.id)
  })

  it('模糊/过暗反光照片要求重拍且不调用 OCR；OCR 失败给出可读提示；空识别不产生题目', async () => {
    const { ctx, ocr, makePhoto } = await setup()
    const blurry = makePhoto('blurry-homework.png')
    const dark = makePhoto('dark-homework.png')
    const good = makePhoto('clear-homework.png')
    const res = await ctx.homeworkService.importFromPaths({ paths: [blurry, dark, good] })
    await ctx.queue.whenIdle()

    const detail = ctx.homeworkService.getBatch(res.batch.id)
    expect(detail.status).toBe('partial')
    const blurryPage = detail.pages.find((p) => !p.quality?.passed && p.quality?.issues.includes('too_blurry'))!
    expect(blurryPage.recognitionStatus).toBe('needs_retake')
    expect(blurryPage.quality?.issues).toEqual(expect.arrayContaining(['too_blurry', 'too_dark']))
    expect(blurryPage.quality?.advice).toBeTruthy()
    expect(blurryPage.ocrText).toBeNull()
    expect(blurryPage.questions).toHaveLength(0)

    const darkPage = detail.pages.find((p) => !p.quality?.passed && p.quality?.issues.includes('glare'))!
    expect(darkPage.recognitionStatus).toBe('needs_retake')
    expect(darkPage.quality?.issues).toEqual(expect.arrayContaining(['too_dark', 'glare']))

    const goodPage = detail.pages.find((p) => p.quality?.passed)!
    expect(goodPage.recognitionStatus).toBe('recognized')
    expect(goodPage.questions).toHaveLength(3)
    // 仅对质量合格的照片调用了 OCR
    expect(ocr.calls).toBe(1)

    // OCR 引擎异常：该页失败但批次有明确状态与提示，不崩溃、不产生错题
    ocr.mode = 'fail'
    const p2 = makePhoto('ocr-fail-page.png')
    const failedBatch = await ctx.homeworkService.importFromPaths({ paths: [p2] })
    await ctx.queue.whenIdle()
    const failedDetail = ctx.homeworkService.getBatch(failedBatch.batch.id)
    expect(failedDetail.status).toBe('failed')
    expect(failedDetail.pages[0].recognitionStatus).toBe('failed_ocr')
    expect(failedDetail.pages[0].ocrError).toContain('文字识别失败')
    expect(failedDetail.questionCount).toBe(0)

    // 识别为空白
    ocr.mode = 'empty'
    const p3 = makePhoto('blank-page.png')
    const blankBatch = await ctx.homeworkService.importFromPaths({ paths: [p3] })
    await ctx.queue.whenIdle()
    const blankDetail = ctx.homeworkService.getBatch(blankBatch.batch.id)
    expect(blankDetail.pages[0].recognitionStatus).toBe('failed_ocr')
    expect(blankDetail.pages[0].ocrError).toContain('没有识别到文字')
    expect(blankDetail.questionCount).toBe(0)

    // 仅支持图片格式
    const txt = makePhoto('note.txt')
    await expect(ctx.homeworkService.importFromPaths({ paths: [txt] })).rejects.toThrow(/没有可以导入的照片/)
  })

  it('云端分析需家长授权；授权后高置信度错题自动入库、低置信度转审核；模型异常自动降级本地规则', async () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    const projectTmp = makeTmpDir()
    cleanups.push(projectTmp.cleanup)
    let modelMode: 'ok' | 'fail' = 'ok'
    let aiAnswer = JSON.stringify({
      questions: [
        {
          questionText: '下面哪个图形是长方形？',
          studentAnswer: '正方形',
          correctAnswer: '长方形',
          kpName: '长方形',
          isCorrect: false,
          causeCode: 'concept_unclear',
          suggestion: '先数一数两条对边是不是一样长。',
          confidence: 0.95
        },
        {
          questionText: '计算 3+4 等于多少？',
          studentAnswer: '6',
          correctAnswer: '7',
          kpName: '',
          isCorrect: false,
          causeCode: 'calculation',
          suggestion: '可以用小棒摆一摆。',
          confidence: 0.4
        }
      ]
    })
    const server = await startMockModelServer(({ res }) => {
      if (modelMode === 'fail') {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'boom' } }))
        return
      }
      sendChatCompletion(res, aiAnswer, 'mock-model')
    })
    cleanups.push(() => server.close())
    const ocr = new FakeOcr()
    ocr.confidence = 95
    const ctx = await createAppContext({
      rootDir: tmp.dir,
      secretStore: new Base64TestSecretStore(),
      version: '0.4.0-test',
      stage: 'test',
      enableOcr: false,
      ocrEngine: ocr,
      imageInspector: new FakeInspector(),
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
    const kpRect = ctx.textbookService.getDetail(imported.imported[0].id).kps.find((k) => k.name === '长方形')!.id
    // 教材导入完成后再配置模型，避免干扰请求计数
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
    let seq = 0
    const makePhoto = (name: string): string => {
      seq += 1
      const p = join(projectTmp.dir, name)
      writeFileSync(p, `homework-photo-${name}-${seq}`)
      return p
    }

    // 默认未授权云端：即使配置了云端模型，也只走本地规则，不发任何模型请求、不产生错题
    const p1 = makePhoto('cloud-page-1.png')
    const batch1 = await ctx.homeworkService.importFromPaths({ paths: [p1] })
    await ctx.queue.whenIdle()
    expect(server.requests.filter((r) => r.url.includes('/chat/completions'))).toHaveLength(0)
    let detail = ctx.homeworkService.getBatch(batch1.batch.id)
    expect(detail.grading?.engine).toBe('ocr-rule')
    expect(detail.grading?.warnings.some((w) => w.includes('未开启“作业内容云端分析”授权'))).toBe(true)
    expect(detail.pages[0].questions).toHaveLength(3)
    expect(detail.pages[0].questions.every((q) => q.reviewStatus === 'pending_parent')).toBe(true)
    expect(ctx.practiceService.listMistakes({})).toHaveLength(0)

    // 家长授权云端分析 → 重新分析：高置信度错题自动收录，低置信度留在待审核
    ctx.settings.set('homework_cloud_allowed', true)
    ctx.homeworkService.reprocess(batch1.batch.id)
    await ctx.queue.whenIdle()
    expect(server.requests.filter((r) => r.url.includes('/chat/completions')).length).toBeGreaterThanOrEqual(1)
    detail = ctx.homeworkService.getBatch(batch1.batch.id)
    expect(detail.status).toBe('completed')
    expect(detail.grading?.engine).toBe('ai-ocr')
    expect(detail.grading?.modelUsed).toBe('mock-model')
    const qs = detail.pages[0].questions
    expect(qs).toHaveLength(2)
    const autoQ = qs.find((q) => q.questionText.includes('长方形'))!
    const lowQ = qs.find((q) => q.questionText.includes('3+4'))!
    // 综合置信度 = min(OCR 置信度, 模型置信度)
    expect(autoQ.confidence).toBeCloseTo(0.95, 2)
    expect(autoQ.reviewStatus).toBe('auto_approved')
    expect(autoQ.kpId).toBe(kpRect)
    expect(autoQ.mistakeId).toBeTruthy()
    expect(lowQ.confidence).toBeCloseTo(0.4, 2)
    expect(lowQ.reviewStatus).toBe('pending_parent')
    expect(lowQ.mistakeId).toBeNull()
    const mistakes = ctx.practiceService.listMistakes({})
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0]).toMatchObject({ source: 'homework', causeCode: 'concept_unclear', reviewStatus: 'auto_approved', occurrenceCount: 1 })

    // 家长拒绝自动收录的题目 → 关联错题被忽略，不再出现在错题本
    const rejected = ctx.homeworkService.reviewQuestion({ questionId: autoQ.id, action: 'reject', reason: 'AI 判错有误' })
    expect(rejected.reviewStatus).toBe('rejected')
    expect(ctx.practiceService.listMistakes({})).toHaveLength(0)

    // 模型 500 异常：自动降级本地规则并记录可读警告
    modelMode = 'fail'
    ctx.settings.set('homework_cloud_allowed', true)
    const p2 = makePhoto('cloud-page-2.png')
    const batch2 = await ctx.homeworkService.importFromPaths({ paths: [p2] })
    await ctx.queue.whenIdle()
    const detail2 = ctx.homeworkService.getBatch(batch2.batch.id)
    expect(detail2.status).toBe('completed')
    expect(detail2.grading?.engine).toBe('ocr-rule')
    expect(detail2.grading?.warnings.some((w) => w.includes('降级为本地规则'))).toBe(true)
    expect(detail2.pages[0].questions.length).toBe(3)
    expect(detail2.pages[0].questions.every((q) => q.reviewStatus === 'pending_parent')).toBe(true)
  })

  it('导出作业分析 JSON；删除批次会清理数据库记录、照片文件，并忽略仅来自该批次的错题', async () => {
    const { ctx, kpIdByName, makePhoto } = await setup()
    const kpRect = kpIdByName['长方形']
    const p1 = makePhoto('export-page.png')
    const res = await ctx.homeworkService.importFromPaths({ paths: [p1], title: '待导出作业' })
    await ctx.queue.whenIdle()
    const detail = ctx.homeworkService.getBatch(res.batch.id)
    const q0 = detail.pages[0].questions[0]
    ctx.homeworkService.reviewQuestion({ questionId: q0.id, action: 'approve', isCorrect: false, kpId: kpRect })
    expect(ctx.practiceService.listMistakes({})).toHaveLength(1)

    const exported = JSON.parse(ctx.homeworkService.exportBatchJson(res.batch.id))
    expect(exported.batch.title).toBe('待导出作业')
    expect(exported.pages[0].questions.length).toBe(3)
    expect(JSON.stringify(exported)).not.toContain('api_key')

    const batchDir = join(ctx.paths.homeworkDir, res.batch.id)
    expect(existsSync(batchDir)).toBe(true)
    ctx.homeworkService.deleteBatch(res.batch.id)
    expect(existsSync(batchDir)).toBe(false)
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM homework_batch WHERE id = ?', res.batch.id)?.c).toBe(0)
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM homework_photo WHERE batch_id = ?', res.batch.id)?.c).toBe(0)
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM extracted_homework_question WHERE batch_id = ?', res.batch.id)?.c).toBe(0)
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM homework_page WHERE batch_id = ?', res.batch.id)?.c).toBe(0)
    expect(ctx.practiceService.listMistakes({})).toHaveLength(0)
    expect(ctx.homeworkService.listBatches()).toHaveLength(0)
  })
})