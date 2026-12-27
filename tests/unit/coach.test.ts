import { describe, expect, it, vi } from 'vitest'
import { CoachService } from '../../src/main/services/coachService'

const questionRow = {
  id: 'q1',
  kp_id: 'kp1',
  type: 'single_choice',
  stem: '一个长方形长 5 厘米、宽 3 厘米，面积是多少？',
  options_json: JSON.stringify(['8 平方厘米', '15 平方厘米', '16 厘米']),
  answer: 'B',
  explanation: '面积 = 长 × 宽 = 5 × 3 = 15 平方厘米。',
  steps_json: JSON.stringify(['面积公式是长 × 宽', '把 5 和 3 代入', '5 × 3 = 15，单位是平方厘米']),
  difficulty: 'easy',
  stage: 'warmup'
}

const kpMeta = {
  kp_id: 'kp1',
  name: '长方形的面积',
  description: '长方形面积等于长乘宽，单位是平方单位。',
  subject: 'math',
  stage: 'primary',
  grade: 3
}

function makeService(reply: string | (() => Promise<string>)): {
  service: CoachService
  prompts: string[]
} {
  const prompts: string[] = []
  const models = {
    chat: vi.fn(async (_purpose: string, req: { messages: { role: string; content: string }[] }) => {
      prompts.push(req.messages.map((m) => m.content).join('\n---\n'))
      if (typeof reply === 'string') return { text: reply, model: 'mock', latencyMs: 1 }
      return { text: await reply(), model: 'mock', latencyMs: 1 }
    })
  }
  const service = new CoachService({
    db: {} as never,
    questions: { getQuestion: () => questionRow } as never,
    knowledge: { getKpMeta: () => kpMeta } as never,
    models: models as never
  })
  return { service, prompts }
}

describe('答题页追问：AI 教练的引导边界', () => {
  it('学生直接索要答案时不进模型，只给一级引导，并标记 blocked', async () => {
    const { service, prompts } = makeService('不应该被调用')
    const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: '直接告诉我答案' })
    expect(res.blocked).toBe(true)
    expect(prompts).toHaveLength(0)
    expect(res.reply).not.toContain('15 平方厘米')
    expect(res.reply).not.toMatch(/正确答案是\s*B/)
    expect(res.suggestions.length).toBeGreaterThan(0)
  })

  it('学生跑题时温和带回题目', async () => {
    const { service, prompts } = makeService('不应该被调用')
    const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: '给我讲个笑话吧' })
    expect(res.blocked).toBe(true)
    expect(prompts).toHaveLength(0)
    expect(res.reply).toContain('题')
  })

  it('模型不听话直接报答案时，二次闸门把答案换成引导', async () => {
    const { service } = makeService('正确答案是 B，因为 5×3=15。')
    const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: '我卡住了，怎么算？' })
    expect(res.blocked).toBe(true)
    expect(res.reply).not.toMatch(/正确答案是\s*B/)
  })

  it('题目上下文与提示级别进入提示词，且要求不泄露答案', async () => {
    const { service, prompts } = makeService('你先把题目里的长和宽分别标出来，你觉得面积和它们是什么关系？')
    const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: '不知道从哪开始' })
    expect(res.blocked).toBe(false)
    expect(prompts[0]).toContain('长方形的面积')
    expect(prompts[0]).toContain('当前提示级别：1 级')
    expect(prompts[0]).toContain('绝对不要写给学生')
    expect(res.level).toBe(1)
  })

  it('同一道题追问次数有上限，超限后提示先自己写', async () => {
    const { service } = makeService('你再看看题目条件。')
    for (let i = 0; i < 8; i += 1) {
      const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: `第 ${i} 次追问` })
      expect(res.remaining).toBe(7 - i)
    }
    const over = await service.ask({ sessionId: 's1', questionId: 'q1', message: '再问一次' })
    expect(over.remaining).toBe(0)
    expect(over.reply).toContain('自己')
  })

  it('模型不可用时用题目自带步骤做离线引导', async () => {
    const { service } = makeService(async () => {
      throw new Error('network down')
    })
    const res = await service.ask({ sessionId: 's1', questionId: 'q1', message: '这题怎么做' })
    expect(res.offline).toBe(true)
    expect(res.reply).toContain('长方形的面积')
    expect(res.reply).not.toContain('15 平方厘米')
  })
})

