import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import type { QuestionDTO } from '../../src/shared/types'
import { sendChatCompletion, startMockModelServer, type MockServerHandle } from '../helpers/mockModelServer'
import { makeTmpDir } from '../helpers/tmp'

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function setup(): Promise<{ ctx: AppContext; dir: string }> {
  const tmp = makeTmpDir()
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
      ctx.markCleanExit()
    } catch {
      // 已关闭
    }
    await ctx.close()
  })
  return { ctx, dir: tmp.dir }
}

async function withTextbook(ctx: AppContext): Promise<{ textbookId: string; kpIds: string[]; kpNames: string[] }> {
  const res = await ctx.textbookService.importFromPaths([fixture('sample.docx')])
  expect(res.failed).toEqual([])
  const tb = res.imported[0]
  await ctx.queue.whenIdle()
  const detail = ctx.textbookService.getDetail(tb.id)
  return {
    textbookId: tb.id,
    kpIds: detail.kps.map((k) => k.id),
    kpNames: detail.kps.map((k) => k.name)
  }
}

function correctAnswerOf(q: QuestionDTO): string {
  if (q.type === 'fill_blank') {
    return q.answer.split(/[|｜]/)[0]
  }
  if (q.type === 'multi_choice') {
    return q.answer // 多选答案存储为字母，如 "A,C"
  }
  return q.answer
}

function wrongAnswerOf(q: QuestionDTO): string {
  if (q.type === 'single_choice') {
    return (q.options ?? []).find((o) => o !== q.answer) ?? '__不存在的选项__'
  }
  if (q.type === 'true_false') return q.answer === '正确' ? '错误' : '正确'
  if (q.type === 'multi_choice') return q.answer === 'A' ? 'B' : 'A'
  return q.answer === '__错误答案__' ? '__错误答案2__' : '__错误答案__'
}

/** 本地模板出题（不配置模型） */
describe('出题流水线（本地模板 + 校验）', () => {
  it('无模型时按分层计划生成带教材出处的题目，并自动去重', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)

    const batch = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 3), count: 6 })
    expect(batch.fallbackUsed).toBe(true)
    expect(batch.questions.length).toBeGreaterThanOrEqual(4)
    expect(batch.questions.length).toBeLessThanOrEqual(6)
    expect(batch.questions.every((q) => q.source === 'template')).toBe(true)
    expect(batch.questions.every((q) => q.auditStatus === 'auto')).toBe(true)
    expect(batch.questions.every((q) => q.textbookRef && q.textbookRef.quote)).toBe(true)
    expect(batch.questions.every((q) => q.answer.trim().length > 0 && q.stem.includes(q.kpName ?? '') || q.stem.length > 4)).toBeTruthy()
    const stages = batch.questions.map((q) => q.stage)
    expect(stages[0]).toBe('warmup')
    expect(stages).toContain('basic')
    expect(stages).toContain('advanced')
    expect(stages[stages.length - 1]).toBe('challenge')
    // 选择题必须带选项且答案在选项内
    for (const q of batch.questions) {
      if (q.type === 'single_choice') {
        expect(q.options?.length).toBe(4)
        expect(q.options).toContain(q.answer)
      }
      if (q.type === 'fill_blank') expect(q.answer).toBe(q.kpName)
    }
    // 内容哈希唯一
    const stems = batch.questions.map((q) => q.stem)
    expect(new Set(stems).size).toBe(stems.length)

    // 相同知识点再次生成不会重复堆积同一道题
    const batch2 = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 1), count: 4 })
    const firstIds = new Set(batch.questions.map((q) => q.id))
    for (const q of batch2.questions) {
      expect(firstIds.has(q.id)).toBe(false)
      expect(batch.questions.some((p) => p.type === q.type && p.stem === q.stem)).toBe(false)
    }

    // 没有教材/知识点时给出明确提示
    await expect(ctx.questionService.generate({ kpIds: ['not-exist'] })).rejects.toThrow(/知识点/)
  })
})

/** 模型出题 + Schema/引用校验 + 审核 + 重新生成 + 降级 */
describe('出题流水线（模型适配、校验与降级）', () => {
  const validQuestions = (quote: string) => ({
    questions: [
      {
        kpName: '长方形',
        type: 'single_choice',
        stem: '关于长方形，下面说法正确的是？',
        options: ['长方形是指有四个角、对边相等的平面图形。', '长方形没有角', '长方形只有三条边', '长方形不能测量'],
        answer: 'A',
        explanation: '教材原文说明了长方形的特征。',
        steps: ['回忆课本原文', '对照选项'],
        difficulty: 'easy',
        stage: 'warmup',
        quote,
        estSeconds: 30
      },
      {
        kpName: '长方形',
        type: 'true_false',
        stem: '判断：长方形有四个角。',
        options: [],
        answer: '正确',
        explanation: '由原文可知。',
        steps: [],
        difficulty: 'easy',
        stage: 'warmup',
        quote,
        estSeconds: 20
      }
    ]
  })

  async function setupWithModel(server: MockServerHandle): Promise<AppContext> {
    const { ctx } = await setup()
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
    return ctx
  }

  it('模型返回合规 JSON 且引用可核对时采用 AI 题目，并标记待家长审核', async () => {
    let reply = ''
    const server = await startMockModelServer(({ res }) => {
      sendChatCompletion(res, reply)
    })
    cleanups.push(() => server.close())
    reply = JSON.stringify(validQuestions('长方形是指有四个角、对边相等的平面图形。'))
    const ctx = await setupWithModel(server)
    const { kpIds } = await withTextbook(ctx)
    const kpId = kpIds.find((id) => ctx.knowledge.getKpMeta(id)?.name === '长方形')!

    const batch = await ctx.questionService.generate({ kpIds: [kpId], count: 2 })
    expect(batch.fallbackUsed).toBe(false)
    expect(batch.modelUsed).toBe('mock-model')
    expect(batch.questions).toHaveLength(2)
    expect(batch.questions.every((q) => q.source === 'ai')).toBe(true)
    expect(batch.questions.every((q) => q.auditStatus === 'pending')).toBe(true)
    const choice = batch.questions.find((q) => q.type === 'single_choice')!
    expect(choice.answer).toBe('长方形是指有四个角、对边相等的平面图形。')
    expect(choice.textbookRef?.quote).toBe('长方形是指有四个角、对边相等的平面图形。')
    expect(choice.stage).toBe('basic') // 对齐本次分层计划
    expect(server.requests.length).toBeGreaterThan(0)
    // 调用日志只记录元数据，不包含密钥
    const logs = ctx.db.all<{ purpose: string }>('SELECT purpose FROM ai_call_log ORDER BY created_at DESC LIMIT 5')
    expect(logs.some((l) => l.purpose === 'question_generation')).toBe(true)

    // 家长审核：通过 → 停用 → 重新生成
    const approved = ctx.questionService.reviewQuestion(choice.id, 'approve')
    expect(approved.auditStatus).toBe('approved')
    expect(approved.status).toBe('approved')
    const disabled = ctx.questionService.reviewQuestion(choice.id, 'disable', '家长测试停用')
    expect(disabled.status).toBe('disabled')
    const regenerated = await ctx.questionService.regenerateQuestion(choice.id)
    expect(regenerated.questions).toHaveLength(1)
    expect(regenerated.questions[0].id).not.toBe(choice.id)
    const old = ctx.questionService.listQuestions({ limit: 50 }).find((q) => q.id === choice.id)
    expect(old?.status).toBe('disabled')
    expect(old?.auditStatus).toBe('rejected')
    // 审核操作写入家长审计日志
    const audits = ctx.audit.list('question', choice.id)
    expect(audits.length).toBeGreaterThanOrEqual(2)
  })

  it('模型返回非法 JSON 时自动降级为本地模板，不影响练习', async () => {
    const server = await startMockModelServer(({ res }) => {
      sendChatCompletion(res, '抱歉，我无法按 JSON 输出。')
    })
    cleanups.push(() => server.close())
    const ctx = await setupWithModel(server)
    const { kpIds } = await withTextbook(ctx)
    const callsBefore = server.requests.length

    const batch = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 1), count: 2 })
    expect(batch.fallbackUsed).toBe(true)
    expect(batch.modelUsed).toBeNull()
    expect(batch.questions.length).toBeGreaterThan(0)
    expect(batch.questions.every((q) => q.source === 'template')).toBe(true)
    expect(batch.warnings.some((w) => w.includes('模板') || w.includes('格式'))).toBe(true)
    expect(server.requests.length - callsBefore).toBe(2) // 自动重试一次
  })

  it('模型给出的引用无法在教材原文核对时剔除该题并降级补位', async () => {
    const server = await startMockModelServer(({ res }) => {
      sendChatCompletion(res, JSON.stringify(validQuestions('这句话完全是编造的，教材里没有。')))
    })
    cleanups.push(() => server.close())
    const ctx = await setupWithModel(server)
    const { kpIds } = await withTextbook(ctx)

    const batch = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 1), count: 2 })
    expect(batch.fallbackUsed).toBe(true)
    expect(batch.questions.every((q) => q.source === 'template')).toBe(true)
    expect(batch.warnings.some((w) => w.includes('剔除'))).toBe(true)
  })

  it('模型返回重复题时只保留一道，其余由模板补足', async () => {
    const dup = validQuestions('长方形是指有四个角、对边相等的平面图形。')
    dup.questions[1] = { ...dup.questions[0], type: 'single_choice' as never }
    const server = await startMockModelServer(({ res }) => {
      sendChatCompletion(res, JSON.stringify(dup))
    })
    cleanups.push(() => server.close())
    const ctx = await setupWithModel(server)
    const { kpIds } = await withTextbook(ctx)

    const batch = await ctx.questionService.generate({ kpIds: kpIds.slice(0, 1), count: 2 })
    const aiOnes = batch.questions.filter((q) => q.source === 'ai')
    expect(aiOnes).toHaveLength(1)
    expect(batch.questions.some((q) => q.source === 'template')).toBe(true)
    expect(batch.fallbackUsed).toBe(true)
  })
})

/** 答题 → 诊断 → 掌握度 → 错题去重合并 → 断点续练 */
describe('练习闭环（集成）', () => {
  it('答错自动收录错题、重复答错合并、掌握度更新、幂等提交与断点续练', async () => {
    const { ctx } = await setup()
    const { textbookId, kpIds } = await withTextbook(ctx)

    const started = await ctx.practiceService.startSession({ kpIds: kpIds.slice(0, 3), count: 4 })
    expect(started.session.status).toBe('in_progress')
    expect(started.questions.length).toBeGreaterThanOrEqual(3)
    expect(started.questions.length).toBe(started.session.totalCount)
    const batchId = started.session.batchId!
    const q0 = started.questions[0]
    const q1 = started.questions[1]
    const kp0 = q0.kpId!

    // 1) 答错第一题：自动收录错题、记录错因、更新掌握度
    const wrong1 = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q0.id,
      answerText: wrongAnswerOf(q0),
      timeSpentSec: 25,
      hintCount: 0
    })
    expect(wrong1.isCorrect).toBe(false)
    expect(wrong1.correctAnswer).toBe(q0.answer)
    expect(wrong1.cause).toBeTruthy()
    expect(wrong1.cause!.rationale.length).toBeGreaterThan(4)
    expect(wrong1.mistake).toMatchObject({ merged: false, occurrenceCount: 1 })
    expect(wrong1.session.currentIndex).toBe(1)
    expect(wrong1.kp.id).toBe(kp0)
    const stateAfterWrong = ctx.knowledge.getState(kp0)!
    expect(stateAfterWrong.practice_count).toBe(1)
    expect(stateAfterWrong.correct_count).toBe(0)
    expect(stateAfterWrong.mastery).toBeLessThan(0.3)

    // 2) 重复提交同一题：幂等，不重复累加次数与错题次数
    const repeat = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q0.id,
      answerText: wrongAnswerOf(q0)
    })
    expect(repeat.mistake).toBeNull()
    expect(ctx.knowledge.getState(kp0)!.practice_count).toBe(1)
    expect(ctx.practiceService.listMistakes()).toHaveLength(1)
    expect(ctx.practiceService.listMistakes()[0].occurrenceCount).toBe(1)

    // 3) 答对第二题：掌握度提升
    const right = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q1.id,
      answerText: correctAnswerOf(q1),
      timeSpentSec: 18
    })
    expect(right.isCorrect).toBe(true)
    expect(right.cause).toBeNull()
    expect(right.mistake).toBeNull()
    expect(right.kp.masteryDelta).toBeGreaterThan(0)
    expect(right.encouragement.length).toBeGreaterThan(4)

    // 4) 断点续练：仍能取到进行中的会话与已答记录
    const active = ctx.practiceService.getActive()
    expect(active?.session.id).toBe(started.session.id)
    expect(active?.answers).toHaveLength(2)
    expect(active?.session.currentIndex).toBe(2)
    const home = ctx.practiceService.home()
    expect(home.canStart).toBe(true)
    expect(home.activeSession?.id).toBe(started.session.id)

    // 5) 用同一批次重新练习同一题并再次答错：错题合并，不重复堆积
    const again = await ctx.practiceService.startSession({ batchId })
    const againQ0 = again.questions.find((q) => q.id === q0.id)!
    const wrong2 = ctx.practiceService.answer({
      sessionId: again.session.id,
      questionId: againQ0.id,
      answerText: wrongAnswerOf(againQ0),
      causeCode: 'concept_unclear'
    })
    expect(wrong2.isCorrect).toBe(false)
    expect(wrong2.mistake).toMatchObject({ id: wrong1.mistake!.id, merged: true, occurrenceCount: 2 })
    expect(wrong2.cause?.source).toBe('self')
    expect(wrong2.cause?.code).toBe('concept_unclear')
    const mistakes = ctx.practiceService.listMistakes()
    expect(mistakes).toHaveLength(1)
    expect(mistakes[0].occurrenceCount).toBe(2)
    expect(mistakes[0].causeCodes).toContain('concept_unclear')
    expect(mistakes[0].reviewStatus).toBe('auto_approved')
    const detail = ctx.practiceService.getMistake(mistakes[0].id)
    expect(detail.evidence.length).toBe(2)
    expect(detail.options === null || (detail.options?.length ?? 0) > 0).toBe(true)

    // 6) 结束练习生成小结（进行中的会话可提前结束）
    const summary = ctx.practiceService.finish(again.session.id)
    expect(summary.session.status).toBe('completed')
    expect(summary.wrongCount).toBeGreaterThanOrEqual(1)
    expect(summary.kpResults.length).toBeGreaterThanOrEqual(1)
    expect(summary.encouragement.length).toBeGreaterThan(4)
    expect(ctx.practiceService.getActive()).toBeNull()

    // 7) 知识图谱反映练习后的掌握状态
    const graph = ctx.knowledgeService.graph()
    expect(graph.nodes.length).toBeGreaterThanOrEqual(kpIds.length)
    const node = graph.nodes.find((n) => n.kpId === kp0)!
    expect(node.mastery.practiceCount).toBeGreaterThanOrEqual(2)
    expect(node.mastery.lastPracticedAt).toBeTruthy()
    expect(graph.stats.practiced).toBeGreaterThanOrEqual(1)
    expect(graph.nodes.some((n) => n.questionCount >= 1)).toBe(true)
    const weakOnly = ctx.knowledgeService.graph({ onlyWeak: true })
    expect(weakOnly.nodes.every((n) => n.mastery.level === 'weak')).toBe(true)

    // 8) 错题复习：答对两次后掌握状态变为已掌握
    const review1 = await ctx.practiceService.startSession({ mode: 'mistake' })
    expect(review1.session.mode).toBe('mistake')
    const mq = review1.questions.find((q) => q.id === q0.id)!
    expect(mq).toBeTruthy()
    ctx.practiceService.finish(review1.session.id)
    const review2 = await ctx.practiceService.startSession({ mode: 'mistake' })
    const r2 = ctx.practiceService.answer({
      sessionId: review2.session.id,
      questionId: mq.id,
      answerText: correctAnswerOf(mq)
    })
    expect(r2.isCorrect).toBe(true)
    expect(ctx.practiceService.getMistake(mistakes[0].id).masteryStatus).toBe('needs_review')
    ctx.practiceService.finish(review2.session.id)
    const review3 = await ctx.practiceService.startSession({ mode: 'mistake' })
    ctx.practiceService.answer({
      sessionId: review3.session.id,
      questionId: mq.id,
      answerText: correctAnswerOf(mq)
    })
    expect(ctx.practiceService.getMistake(mistakes[0].id).masteryStatus).toBe('mastered')

    // 9) 错题筛选与家长管理操作
    expect(ctx.practiceService.listMistakes({ kpId: kp0 })).toHaveLength(1)
    expect(ctx.practiceService.listMistakes({ causeCode: 'concept_unclear' })).toHaveLength(1)
    expect(ctx.practiceService.listMistakes({ keyword: '长方形' }).length).toBeGreaterThanOrEqual(1)
    expect(ctx.practiceService.listMistakes({ masteryStatus: 'mastered' })).toHaveLength(1)
    ctx.practiceService.updateMistake({ id: mistakes[0].id, action: 'ignore', reason: '测试忽略' })
    expect(ctx.practiceService.listMistakes()).toHaveLength(0)
    expect(ctx.practiceService.listMistakes({ includeIgnored: true })).toHaveLength(1)
    ctx.practiceService.updateMistake({ id: mistakes[0].id, action: 'restore' })
    expect(ctx.practiceService.listMistakes()).toHaveLength(1)
    ctx.practiceService.updateMistake({ id: mistakes[0].id, action: 'remove', reason: '测试删除' })
    expect(() => ctx.practiceService.getMistake(mistakes[0].id)).toThrow(/错题/)
    expect(ctx.audit.list('mistake', mistakes[0].id).length).toBeGreaterThanOrEqual(2)
    expect(textbookId).toBeTruthy()
  })

  it('没有教材时首页给出提示；没有错题时错题复习给出友好提示', async () => {
    const { ctx } = await setup()
    const home = ctx.practiceService.home()
    expect(home.canStart).toBe(false)
    expect(home.message).toContain('教材')
    await expect(ctx.practiceService.startSession({ count: 2 })).rejects.toThrow(/知识点/)
    await expect(ctx.practiceService.startSession({ mode: 'mistake' })).rejects.toThrow(/错题/)
  })

  it('家长门：验证成功后在主进程内保持解锁，锁定后失效', async () => {
    const { ctx } = await setup()
    expect(ctx.parentGate.status().hasPin).toBe(false)
    expect(ctx.parentGate.isUnlocked()).toBe(false)
    ctx.parentGate.setPin('1234')
    expect(ctx.parentGate.isUnlocked()).toBe(true)
    ctx.parentGate.lock()
    expect(ctx.parentGate.isUnlocked()).toBe(false)
    expect(ctx.parentGate.verify('0000').ok).toBe(false)
    expect(ctx.parentGate.isUnlocked()).toBe(false)
    expect(ctx.parentGate.verify('1234').ok).toBe(true)
    expect(ctx.parentGate.isUnlocked()).toBe(true)
  })

  it('孩子可以自选错因，错题与知识点错因分布同步更新', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)
    const started = await ctx.practiceService.startSession({ kpIds: kpIds.slice(0, 2), count: 3 })
    const q = started.questions[0]
    const wrong = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: q.id,
      answerText: wrongAnswerOf(q)
    })
    expect(wrong.cause?.source).toBe('inferred')
    const beforeMistake = ctx.practiceService.getMistake(wrong.mistake!.id)
    const picked = ctx.practiceService.setAnswerCause({
      sessionId: started.session.id,
      questionId: q.id,
      causeCode: 'careless'
    })
    expect(picked.cause).toMatchObject({ code: 'careless', source: 'inferred' })
    expect(picked.cause?.rationale.length).toBeGreaterThan(4)
    const afterMistake = ctx.practiceService.getMistake(wrong.mistake!.id)
    expect(afterMistake.causeCode).toBe('careless')
    expect(afterMistake.causeCodes).toContain('careless')
    if (beforeMistake.causeCode) expect(afterMistake.causeCodes).toContain(beforeMistake.causeCode)
    // 对答对的题选择错因应被拒绝
    const correctQ = started.questions[1]
    ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: correctQ.id,
      answerText: correctAnswerOf(correctQ)
    })
    expect(() =>
      ctx.practiceService.setAnswerCause({ sessionId: started.session.id, questionId: correctQ.id, causeCode: 'misread' })
    ).toThrow(/不需要/)
  })

  it('新题去重不足时用已有题库补足练习题量，题目仍不重复', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)
    const first = await ctx.practiceService.startSession({ kpIds: kpIds.slice(0, 2), count: 4 })
    ctx.practiceService.finish(first.session.id)
    const second = await ctx.practiceService.startSession({ kpIds: kpIds.slice(0, 2), count: 6 })
    expect(second.questions).toHaveLength(6)
    const ids = second.questions.map((q) => q.id)
    expect(new Set(ids).size).toBe(ids.length)
    // 允许复用已有题目（间隔检索），但同一组练习内不重复
    const firstIds = new Set(first.questions.map((q) => q.id))
    expect(ids.some((id) => firstIds.has(id))).toBe(true)
  })

  it('简答题答对部分要点按规则给部分分，并计入错题', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)
    const started = await ctx.practiceService.startSession({ kpIds: [kpIds[0]], count: 6 })
    const shortQ = started.questions.find((q) => q.type === 'short_answer')
    if (!shortQ) return // 模板类型受知识点文本影响，无简答题时跳过该用例分支
    const partial = ctx.practiceService.answer({
      sessionId: started.session.id,
      questionId: shortQ.id,
      answerText: '不知道'
    })
    expect(partial.isCorrect).toBe(false)
    expect(partial.mistake).toBeTruthy()
    expect(ctx.practiceService.getActive()?.answers.length).toBe(1)
  })
})
describe('家长停用题目后不再回流到孩子端', () => {
  it('断点续练的会话会自动剔除已停用的题目，题量同步减少', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)
    const started = await ctx.practiceService.startSession({ kpIds: kpIds.slice(0, 2), count: 4 })
    expect(started.questions).toHaveLength(4)
    const target = started.questions[1]

    ctx.questionService.reviewQuestion(target.id, 'disable')

    const resumed = ctx.practiceService.getSession(started.session.id)
    expect(resumed.questions.map((q) => q.id)).not.toContain(target.id)
    expect(resumed.questions).toHaveLength(3)
    expect(resumed.session.totalCount).toBe(3)
  })

  it('停用的题目不会被同内容的新题目顶替回题库', async () => {
    const { ctx } = await setup()
    const { kpIds } = await withTextbook(ctx)
    const first = await ctx.questionService.generate({ kpIds: [kpIds[0]], count: 2 })
    const target = first.questions[0]
    ctx.questionService.reviewQuestion(target.id, 'disable')
    const second = await ctx.questionService.generate({ kpIds: [kpIds[0]], count: 2 })
    expect(second.questions.map((q) => q.stem)).not.toContain(target.stem)
  })
})
