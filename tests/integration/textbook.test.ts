import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import type { OcrEngine } from '../../src/main/ocr/ocrAdapter'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import { sendChatCompletion, startMockModelServer } from '../helpers/mockModelServer'
import { makeTmpDir } from '../helpers/tmp'

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function setup(opts: { ocrEngine?: OcrEngine; rootDir?: string } = {}): Promise<{ ctx: AppContext; dir: string }> {
  const tmp = opts.rootDir ? { dir: opts.rootDir, cleanup: () => undefined } : makeTmpDir()
  if (!opts.rootDir) cleanups.push(tmp.cleanup)
  const ctx = await createAppContext({
    rootDir: tmp.dir,
    secretStore: new Base64TestSecretStore(),
    version: '0.1.0-test',
    stage: 'test',
    enableOcr: false,
    consoleLog: false,
    queuePollMs: 10,
    ocrEngine: opts.ocrEngine
  })
  cleanups.push(async () => {
    try {
      ctx.markCleanExit()
    } catch {
      // 已关闭
    }
    await ctx.close()
  })
  return { ctx, dir: tmp.dir }
}

describe('教材导入与解析（集成）', () => {
  it('导入 Word 教材：生成章节、带出处的知识点、分析报告与版本快照，并可导出 Markdown', async () => {
    const { ctx, dir } = await setup()
    const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    expect(res.failed).toEqual([])
    expect(res.imported).toHaveLength(1)
    const tb = res.imported[0]
    expect(tb.parseStatus).toBe('pending')
    expect(tb.subject).toBe('math')

    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(tb.id)
    expect(detail.textbook.parseStatus).toBe('done')

    const titles = detail.chapters.map((c) => c.title)
    expect(titles).toContain('第一单元 认识图形')
    expect(titles).toContain('1.1 认识长方形')
    expect(titles).toContain('第二单元 加减法')

    const unit2 = detail.chapters.find((c) => c.title === '第二单元 加减法')!
    const sub = detail.chapters.find((c) => c.title === '2.1 两位数加一位数')!
    expect(sub.parentId).toBe(unit2.id)
    expect(unit2.pageStart).toBeNull() // Word 没有页码，出处用段落与章节表达

    const kp = detail.kps.find((k) => k.name === '长方形')!
    expect(kp).toBeTruthy()
    expect(kp.ref?.quote).toContain('长方形是指')
    expect(kp.ref?.paragraph).toBeGreaterThan(0)
    expect(kp.chapterTitle).toBe('第一单元 认识图形')
    expect(kp.origin).toBe('textbook')
    expect(kp.reviewStatus).toBe('pending')
    expect(detail.kps.find((k) => k.name === '认识正方形')).toBeTruthy()
    expect(detail.kps.find((k) => k.name === '加法')).toBeTruthy()

    expect(detail.report?.modelEnhanced).toBe(false)
    expect(detail.report?.stats.chapters).toBe(detail.chapters.length)
    expect(detail.report?.stats.kps).toBe(detail.kps.length)
    expect(detail.report?.stats.chunks).toBeGreaterThan(0)

    expect(detail.versions).toHaveLength(1)
    expect(detail.versions[0].hasSnapshot).toBe(true)
    expect(detail.versions[0].isCurrent).toBe(true)

    const out = join(dir, 'report.md')
    ctx.textbookService.exportMarkdown(tb.id, out)
    const md = readFileSync(out, 'utf8')
    expect(md).toContain('教材分析报告')
    expect(md).toContain('知识点与教材出处')
    expect(md).toContain('长方形')
    expect(md).toContain('原文：')
  })

  it('重复上传自动去重；重新解析生成新版本；可恢复到旧版本并自动备份', async () => {
    const { ctx } = await setup()
    const first = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await ctx.queue.whenIdle()
    const tb = first.imported[0]

    const dup = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    expect(dup.duplicates).toHaveLength(1)
    expect(dup.duplicates[0].id).toBe(tb.id)
    expect(dup.imported).toHaveLength(0)
    expect(ctx.textbookService.list()).toHaveLength(1)

    const v1 = ctx.textbookService.getDetail(tb.id).versions[0]
    const rp = ctx.textbookService.reparse(tb.id)
    expect(rp.versionNo).toBe(2)
    await ctx.queue.whenIdle()

    let detail = ctx.textbookService.getDetail(tb.id)
    expect(detail.textbook.currentVersion).toBe(2)
    expect(detail.versions).toHaveLength(2)
    const v1Before = detail.versions.find((v) => v.versionNo === 1)!
    expect(v1Before.hasSnapshot).toBe(true)
    expect(detail.versions.find((v) => v.versionNo === 2)?.hasSnapshot).toBe(true)

    const restored = ctx.textbookService.restoreVersion(tb.id, v1.id)
    expect(restored.textbook.currentVersion).toBe(1)
    expect(restored.chapters.map((c) => c.title)).toContain('第一单元 认识图形')
    expect(restored.kps.length).toBeGreaterThan(0)

    detail = ctx.textbookService.getDetail(tb.id)
    expect(detail.versions.find((v) => v.versionNo === 1)?.isCurrent).toBe(true)

    const reasons = ctx.backups.list().map((b) => b.reason)
    expect(reasons).toContain('pre_operation')
    expect(reasons).toContain('pre_restore')
  })

  it('删除进入回收站可恢复；重复上传已删除教材自动恢复而不产生重复数据', async () => {
    const { ctx } = await setup()
    const first = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await ctx.queue.whenIdle()
    const tb = first.imported[0]

    ctx.textbookService.softDelete(tb.id)
    expect(ctx.textbookService.list(false)).toHaveLength(0)
    expect(ctx.textbookService.list(true)).toHaveLength(1)
    expect(ctx.textbookService.list(true)[0].deletedAt).toBeTruthy()

    const again = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    expect(again.imported).toHaveLength(1)
    expect(again.imported[0].id).toBe(tb.id)
    expect(again.imported[0].deletedAt).toBeNull()
    expect(ctx.textbookService.list(false)).toHaveLength(1)

    ctx.textbookService.softDelete(tb.id)
    const restored = ctx.textbookService.restore(tb.id)
    expect(restored.deletedAt).toBeNull()
    expect(ctx.textbookService.list(false)).toHaveLength(1)
  })

  it('PPT 教材：按幻灯片生成章节与知识点', async () => {
    const { ctx } = await setup()
    const res = await ctx.textbookService.importFromPaths([fixture('sample.pptx')])
    expect(res.failed).toEqual([])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.textbook.pageCount).toBe(3)
    expect(detail.chapters.map((c) => c.title)).toEqual([
      '第一单元 分数的初步认识',
      '认识二分之一',
      '认识四分之一'
    ])
    const kp = detail.kps.find((k) => k.name === '分数')
    expect(kp).toBeTruthy()
    expect(kp?.ref?.page).toBe(1)
    expect(kp?.ref?.quote).toContain('分数是指')
  })

  it('EPUB 教材：按 spine 顺序生成章节', async () => {
    const { ctx } = await setup()
    const res = await ctx.textbookService.importFromPaths([fixture('sample.epub')])
    expect(res.failed).toEqual([])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.chapters.map((c) => c.title)).toEqual(['第一章 种子', '第二章 发芽'])
    expect(detail.kps.map((k) => k.name)).toEqual(expect.arrayContaining(['种子', '发芽']))
  })

  it('PDF 教材：提取文本层并按标题切分章节，知识点带页码', async () => {
    const { ctx } = await setup()
    const res = await ctx.textbookService.importFromPaths([fixture('sample.pdf')])
    expect(res.failed).toEqual([])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.textbook.pageCount).toBe(2)
    const titles = detail.chapters.map((c) => c.title)
    expect(titles).toContain('Chapter 1 Numbers')
    expect(titles).toContain('1.1 Counting')
    expect(titles).toContain('2.2 Squares')
    const kp = detail.kps.find((k) => k.name === 'Counting')!
    expect(kp).toBeTruthy()
    expect(kp.ref?.page).toBe(1)
    expect(detail.kps.find((k) => k.name === 'Shapes') ?? detail.kps.find((k) => k.name === 'Circles')).toBeTruthy()
  })

  it('不支持的类型与损坏文件给出明确提示，不崩溃且不留下脏数据', async () => {
    const { ctx, dir } = await setup()
    const txt = join(dir, 'notes.txt')
    writeFileSync(txt, 'hello', 'utf8')
    const broken = join(dir, 'broken.pdf')
    writeFileSync(broken, '%PDF-1.4 this is not a real pdf', 'utf8')

    const res = await ctx.textbookService.importFromPaths([txt, broken])
    expect(res.imported).toHaveLength(1)
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0].error).toContain('不支持的文件类型')

    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('failed')
    expect(detail.textbook.parseError).toBeTruthy()
    expect(detail.chapters).toHaveLength(0)
    expect(detail.kps).toHaveLength(0)
  })

  it('配置了模型且返回合规 JSON 时启用 AI 辅助提取，并核对出处', async () => {
    const server = await startMockModelServer(({ res }) => {
      const payload = {
        summary: '本册学习平面图形与加减法。',
        knowledgePoints: [
          {
            name: '四边形',
            description: '由四条边围成的平面图形',
            chapterTitle: '第一单元 认识图形',
            quote: '长方形有两条长边和两条短边'
          }
        ]
      }
      sendChatCompletion(res, JSON.stringify(payload))
    })
    cleanups.push(() => server.close())
    const { ctx } = await setup()
    ctx.models.save({
      name: 'mock',
      provider: 'custom',
      baseUrl: server.url,
      apiKey: 'sk-mock',
      textModel: 'mock-chat',
      timeoutMs: 5000,
      maxRetries: 0
    })

    const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.report?.modelEnhanced).toBe(true)
    expect(detail.report?.summary).toContain('平面图形')
    const kp = detail.kps.find((k) => k.name === '四边形')!
    expect(kp).toBeTruthy()
    expect(kp.origin).toBe('ai_inferred')
    expect(kp.ref?.quote).toContain('长方形有两条长边')
    expect(kp.ref?.paragraph).toBeGreaterThan(0)
    // 规则提取的知识点仍然保留
    expect(detail.kps.find((k) => k.name === '长方形')).toBeTruthy()
  })

  it('模型不可用时自动降级为本地规则，不影响解析成功', async () => {
    const { ctx } = await setup()
    ctx.models.save({
      name: 'unreachable',
      provider: 'custom',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'sk-x',
      textModel: 'mock',
      timeoutMs: 1500,
      maxRetries: 0
    })
    const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.report?.modelEnhanced).toBe(false)
    expect(detail.report?.warnings.join('')).toContain('AI 辅助提取未启用')
    expect(detail.kps.find((k) => k.name === '长方形')).toBeTruthy()
  })

  it('图片教材走 OCR 适配器；OCR 失败时给出明确错误', async () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    const png = join(tmp.dir, 'lesson.png')
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const fakeOcr: OcrEngine = {
      recognize: async () => ({
        text: '第一单元 认识钟表\n钟表是指用来计量时间的工具。\n1.1 认识时针\n时针是指钟面上短的指针。',
        confidence: 88
      }),
      terminate: async () => undefined
    }
    const { ctx } = await setup({ ocrEngine: fakeOcr })
    const res = await ctx.textbookService.importFromPaths([png])
    await ctx.queue.whenIdle()
    const detail = ctx.textbookService.getDetail(res.imported[0].id)
    expect(detail.textbook.parseStatus).toBe('done')
    expect(detail.report?.stats.ocrUsed).toBe(true)
    expect(detail.report?.warnings.join('')).toContain('置信度')
    expect(detail.kps.map((k) => k.name)).toEqual(expect.arrayContaining(['钟表', '时针']))
    await ctx.close()

    const failingOcr: OcrEngine = {
      recognize: async () => {
        throw new Error('识别引擎崩溃')
      },
      terminate: async () => undefined
    }
    const second = await setup({ ocrEngine: failingOcr })
    const res2 = await second.ctx.textbookService.importFromPaths([png])
    await second.ctx.queue.whenIdle()
    const detail2 = second.ctx.textbookService.getDetail(res2.imported[0].id)
    expect(detail2.textbook.parseStatus).toBe('failed')
    expect(detail2.textbook.parseError).toContain('文字识别失败')
  })
})

describe('异常退出恢复（集成）', () => {
  it('未正常退出时重启能检测到并恢复；被中断的解析任务会自动续跑', async () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)

    const first = await setup({ rootDir: tmp.dir })
    expect(first.ctx.crashRecovered).toBe(false)
    const res = await first.ctx.textbookService.importFromPaths([fixture('sample.docx')])
    await first.ctx.queue.whenIdle()
    const tbId = res.imported[0].id
    expect(first.ctx.textbookService.getDetail(tbId).textbook.parseStatus).toBe('done')

    // 模拟异常退出瞬间：任务处于 running、教材处于 parsing，随后进程直接消失（不调用 markCleanExit）
    first.ctx.db.run("UPDATE job SET status = 'running' WHERE type = 'parse_textbook'")
    first.ctx.textbooks.update(tbId, { parse_status: 'parsing' })
    await first.ctx.close()

    const second = await setup({ rootDir: tmp.dir })
    expect(second.ctx.crashRecovered).toBe(true)
    expect(second.ctx.info().crashRecovered).toBe(true)

    await second.ctx.queue.whenIdle()
    const recovered = second.ctx.textbookService.getDetail(tbId)
    expect(recovered.textbook.parseStatus).toBe('done')
    const jobs = second.ctx.jobs.list(10)
    expect(jobs.every((j) => j.status === 'done')).toBe(true)

    // 正常退出后再次启动不应误报
    second.ctx.markCleanExit()
    await second.ctx.close()
    const third = await setup({ rootDir: tmp.dir })
    expect(third.ctx.crashRecovered).toBe(false)
    expect(third.ctx.textbookService.getDetail(tbId).kps.length).toBeGreaterThan(0)
    await third.ctx.close()
  })
})