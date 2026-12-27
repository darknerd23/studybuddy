import { describe, expect, it } from 'vitest'
import type { ModelService } from '../../src/main/ai/modelService'
import { assembleLinear, buildDoc } from '../../src/main/parsers/structure'
import { enhanceWithModel } from '../../src/main/services/textbookEnhance'
import { ModelError } from '../../src/main/util/errors'

const doc = buildDoc(
  assembleLinear([
    { page: 1, text: '第一单元 认识图形' },
    { page: 1, text: '长方形是指有四个角、对边相等的平面图形。' },
    { page: 1, text: '1.1 认识长方形' },
    { page: 1, text: '长方形有两条长边和两条短边。' },
    { page: 2, text: '第二单元 加减法' },
    { page: 2, text: '加法是指把两个数合并成一个数的运算。' }
  ])
)

function stubModel(reply: string | (() => Promise<never>)): ModelService {
  return {
    chat: async () => {
      if (typeof reply === 'function') return reply()
      return { text: reply, model: 'stub', latencyMs: 1 }
    }
  } as unknown as ModelService
}

describe('教材 AI 增强分析：输出校验与出处核对', () => {
  it('只保留能在原文中逐字核对到的知识点，并定位到章节与段落', async () => {
    const reply = JSON.stringify({
      summary: '本册学习图形和加减法。',
      knowledgePoints: [
        { name: '长方形', description: '四个角、对边相等的平面图形', chapterTitle: '第一单元 认识图形', quote: '长方形是指有四个角、对边相等的平面图形' },
        { name: '凭空捏造', description: '教材里没有的内容', chapterTitle: '第一单元 认识图形', quote: '这是一句教材里根本不存在的话' }
      ]
    })
    const result = await enhanceWithModel(stubModel(reply), { title: '一年级数学', doc })
    expect(result.summary).toBe('本册学习图形和加减法。')
    expect(result.kps).toHaveLength(1)
    const kp = result.kps[0]
    expect(kp.name).toBe('长方形')
    expect(kp.origin).toBe('ai_inferred')
    expect(kp.chapterTitle).toBe('第一单元 认识图形')
    expect(kp.paragraph).toBe(1)
    expect(kp.page).toBe(1)
    expect(kp.quote).toContain('长方形是指')
  })

  it('模型输出不是 JSON 时抛出 invalid_output，由调用方降级', async () => {
    await expect(enhanceWithModel(stubModel('这不是 JSON'), { title: 't', doc })).rejects.toMatchObject({
      code: 'invalid_output'
    })
  })

  it('模型输出不符合 Schema 时抛出 invalid_output', async () => {
    const badSchema = JSON.stringify({ summary: 'x', knowledgePoints: 'oops' })
    await expect(enhanceWithModel(stubModel(badSchema), { title: 't', doc })).rejects.toBeInstanceOf(ModelError)
  })

  it('所有引用都无法核对时视为失败，不得伪装成教材原文', async () => {
    const reply = JSON.stringify({
      summary: 'x',
      knowledgePoints: [{ name: '虚构一', description: 'x', chapterTitle: '第一单元', quote: '原文中不存在' }]
    })
    await expect(enhanceWithModel(stubModel(reply), { title: 't', doc })).rejects.toMatchObject({
      code: 'invalid_output'
    })
  })

  it('模型调用异常时抛出 ModelError 供上游降级', async () => {
    const failing = stubModel(async () => {
      throw new ModelError('timeout', '模型响应超时')
    })
    await expect(enhanceWithModel(failing, { title: 't', doc })).rejects.toBeInstanceOf(ModelError)
  })
})