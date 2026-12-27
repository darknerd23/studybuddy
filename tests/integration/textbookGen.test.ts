import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import { sendChatCompletion, startMockModelServer, type MockServerHandle } from '../helpers/mockModelServer'
import { makeTmpDir } from '../helpers/tmp'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function setup(): Promise<AppContext> {
  const tmp = makeTmpDir('sb-aigen-')
  cleanups.push(tmp.cleanup)
  const ctx = await createAppContext({
    rootDir: tmp.dir,
    secretStore: new Base64TestSecretStore(),
    version: '0.1.0-test',
    stage: 'test',
    enableOcr: false,
    consoleLog: false,
    queuePollMs: 10
  })
  cleanups.push(async () => {
    try {
      await ctx.queue.whenIdle()
    } catch {
      // 队列已停止
    }
    try {
      ctx.markCleanExit()
    } catch {
      // 已关闭
    }
    await ctx.close()
  })
  return ctx
}

function useModel(ctx: AppContext, server: MockServerHandle): void {
  ctx.models.save({
    name: '本地 Mock 模型',
    provider: 'custom',
    baseUrl: server.url,
    apiKey: 'sk-test-12345678',
    textModel: 'mock-model',
    isDefault: true,
    maxRetries: 0,
    timeoutMs: 5000
  })
}

const outlineReply = JSON.stringify({
  title: '人教版二年级数学上册',
  summary: '认识长度单位、100 以内加减法与表内乘法。',
  chapters: [
    {
      title: '第一单元 长度单位',
      summary: '认识厘米和米',
      knowledgePoints: [
        { name: '厘米的认识', description: '知道 1 厘米有多长，会用尺子量短物体' },
        { name: '米的认识', description: '知道 1 米 = 100 厘米' }
      ]
    },
    {
      title: '第二单元 100 以内的加法和减法',
      summary: '两位数加减两位数',
      knowledgePoints: [{ name: '两位数加两位数（进位）', description: '个位相加满十向十位进一' }]
    }
  ]
})

const contentReply = (names: string[]): string =>
  JSON.stringify({
    knowledgePoints: names.map((name) => ({
      name,
      content: `${name}：先看定义，再看例子，最后记住常见错误。例如用尺子量铅笔长约 18 厘米。`
    }))
  })

describe('智能生成教材（AI 大纲 + 后台补充讲解）', () => {
  it('没有配置模型时给出友好提示', async () => {
    const ctx = await setup()
    await expect(
      ctx.textbookGenService.generateOutline({ stage: 'primary', grade: 2, subject: 'math', edition: '人教版', volume: 'upper' })
    ).rejects.toThrowError(/模型/)
  })

  it('按年级/科目/版本生成大纲，写入教材库后可直接用于出题', async () => {
    const server = await startMockModelServer(({ res, body }) => {
      const userText: string = body?.messages?.find((m: { role: string }) => m.role === 'user')?.content ?? ''
      if (userText.includes('教学大纲')) {
        sendChatCompletion(res, outlineReply)
        return
      }
      const names = [...userText.matchAll(/^\d+\.\s*(.+?)（/gm)].map((m) => m[1])
      sendChatCompletion(res, contentReply(names))
    })
    cleanups.push(() => server.close())

    const ctx = await setup()
    useModel(ctx, server)

    const outline = await ctx.textbookGenService.generateOutline({
      stage: 'primary',
      grade: 2,
      subject: 'math',
      edition: '人教版',
      volume: 'upper'
    })
    expect(outline.chapters).toHaveLength(2)
    expect(outline.title).toContain('人教版')
    expect(outline.title).toContain('二年级')
    expect(outline.chapters[0].kps.map((k) => k.name)).toContain('厘米的认识')

    const created = ctx.textbookGenService.create({
      stage: 'primary',
      grade: 2,
      subject: 'math',
      edition: '人教版',
      volume: 'upper',
      outline: { title: outline.title, summary: outline.summary, chapters: outline.chapters }
    })
    expect(created.textbook.fileType).toBe('ai')
    expect(created.textbook.parseStatus).toBe('parsing')

    await ctx.queue.whenIdle()

    const detail = ctx.textbookService.getDetail(created.textbook.id)
    expect(detail.chapters.length).toBe(2)
    expect(detail.kps.length).toBe(3)

    const list = ctx.textbookService.list(false)
    const saved = list.find((t) => t.id === created.textbook.id)!
    expect(saved.parseStatus).toBe('done')
    expect(saved.kpCount).toBe(3)

    // 生成的知识点已经进入知识图谱，可以直接出题
    const graph = ctx.knowledge.listGraphRows()
    const kpIds = graph.filter((row) => row.subject === 'math' && row.grade === 2).map((row) => row.kp_id)
    expect(kpIds.length).toBe(3)
    const batch = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 2), count: 4 })
    expect(batch.questions.length).toBeGreaterThan(0)
  })

  it('同一版本重复生成会被去重拦截', async () => {
    const server = await startMockModelServer(({ res, body }) => {
      const userText: string = body?.messages?.find((m: { role: string }) => m.role === 'user')?.content ?? ''
      if (userText.includes('教学大纲')) {
        sendChatCompletion(res, outlineReply)
        return
      }
      const names = [...userText.matchAll(/^\d+\.\s*(.+?)（/gm)].map((m) => m[1])
      sendChatCompletion(res, contentReply(names))
    })
    cleanups.push(() => server.close())

    const ctx = await setup()
    useModel(ctx, server)

    const outline = await ctx.textbookGenService.generateOutline({
      stage: 'primary',
      grade: 2,
      subject: 'math',
      edition: '人教版',
      volume: 'upper'
    })
    const payload = {
      stage: 'primary',
      grade: 2,
      subject: 'math' as const,
      edition: '人教版',
      volume: 'upper' as const,
      outline: { title: outline.title, summary: outline.summary, chapters: outline.chapters }
    }
    ctx.textbookGenService.create(payload)
    expect(() => ctx.textbookGenService.create(payload)).toThrowError(/已经生成过/)
  })

  it('按「我的需求」生成：支持研究生学段、自定义科目与参照已有教材的单元结构', async () => {
    const seenPrompts: string[] = []
    const server = await startMockModelServer(({ res, body }) => {
      const userText: string = body?.messages?.find((m: { role: string }) => m.role === 'user')?.content ?? ''
      seenPrompts.push(userText)
      if (userText.includes('教学大纲')) {
        sendChatCompletion(res, outlineReply)
        return
      }
      const names = [...userText.matchAll(/^\d+\.\s*(.+?)（/gm)].map((m) => m[1])
      sendChatCompletion(res, contentReply(names))
    })
    cleanups.push(() => server.close())

    const ctx = await setup()
    useModel(ctx, server)

    // 先造一本「参照教材」（小学），用来提供单元结构
    const ref = ctx.textbookGenService.create({
      stage: 'primary',
      grade: 2,
      subject: 'math',
      edition: '人教版',
      volume: 'upper',
      outline: {
        title: '人教版·二年级数学上册',
        summary: '参照用',
        chapters: [
          { title: '第一单元 长度单位', summary: '', kps: [{ name: '厘米的认识', description: '1 厘米' }] },
          { title: '第二单元 100 以内加减法', summary: '', kps: [{ name: '进位加法', description: '满十进一' }] }
        ]
      }
    })
    await ctx.queue.whenIdle()

    const outline = await ctx.textbookGenService.generateOutline({
      mode: 'custom',
      stage: 'graduate',
      grade: 1,
      subject: '机器学习',
      requirement: '想做课题，需要吃透模型评估与过拟合的诊断方法',
      weeks: 4,
      depth: 'deep',
      referenceTextbookId: ref.textbook.id
    })
    expect(outline.chapters.length).toBeGreaterThan(0)
    // 需求模式和参照结构都进入了提示词
    const prompt = seenPrompts.find((p) => p.includes('教学大纲')) ?? ''
    expect(prompt).toContain('模型评估')
    expect(prompt).toContain('参照结构')
    expect(prompt).toContain('研一')
    expect(prompt).toContain('第一单元 长度单位')

    const created = ctx.textbookGenService.create({
      mode: 'custom',
      stage: 'graduate',
      grade: 1,
      subject: '机器学习',
      requirement: '想做课题，需要吃透模型评估与过拟合的诊断方法',
      weeks: 4,
      depth: 'deep',
      outline: { title: outline.title, summary: outline.summary, chapters: outline.chapters }
    })
    expect(created.textbook.stage).toBe('graduate')
    expect(created.textbook.subject).toBe('机器学习')
    await ctx.queue.whenIdle()

    const scope = ctx.practiceService.scopeOptions()
    expect(scope.stages).toContain('graduate')
    expect(scope.subjects).toContain('机器学习')
    expect(scope.kps.every((k) => k.stage !== 'graduate' || k.subject === '机器学习')).toBe(true)

    // 今日「只练还不熟」会给出可用于一键开练的知识点
    const home = ctx.practiceService.home()
    expect(home.focusKpCount).toBe(home.focusKpIds.length)
    expect(home.focusKpCount).toBeGreaterThan(0)
  })
})



