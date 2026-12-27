import { afterEach, describe, expect, it } from 'vitest'
import { KpEnhanceResponseSchema } from '@shared/schemas'
import { ModelService } from '../../src/main/ai/modelService'
import { OpenAICompatibleAdapter, type AdapterConfig } from '../../src/main/ai/openaiCompatible'
import { extractJson, validateWithSchema } from '../../src/main/ai/validator'
import { ModelConfigRepo } from '../../src/main/repositories/modelConfigRepo'
import { Base64TestSecretStore, type SecretStore } from '../../src/main/security/secretStore'
import { AppError, ModelError } from '../../src/main/util/errors'
import { sendChatCompletion, startMockModelServer } from '../helpers/mockModelServer'
import { makeMemoryDb } from '../helpers/tmp'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

function adapterConfig(baseUrl: string, overrides: Partial<AdapterConfig> = {}): AdapterConfig {
  return {
    provider: 'custom',
    baseUrl,
    apiKey: 'sk-test-key',
    model: 'mock-chat',
    timeoutMs: 3000,
    maxRetries: 1,
    temperature: 0.2,
    supportsJsonMode: true,
    ...overrides
  }
}

describe('结构化输出校验', () => {
  it('extractJson 兼容纯 JSON、代码围栏与前后说明文字', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 })
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 })
    expect(extractJson('好的，结果如下：\n{"a":3}\n希望有帮助')).toEqual({ a: 3 })
    expect(extractJson('完全不是 JSON')).toBeNull()
  })

  it('KpEnhanceResponse Schema 校验：合法通过，缺字段/多余字段被拒绝', () => {
    const valid = {
      summary: '本册讲图形与加减法',
      knowledgePoints: [{ name: '长方形', description: '有四个角', chapterTitle: '第一单元', quote: '长方形是指有四个角' }]
    }
    const ok = validateWithSchema(KpEnhanceResponseSchema, valid)
    expect(ok.ok).toBe(true)

    const missing = validateWithSchema(KpEnhanceResponseSchema, { summary: 'x', knowledgePoints: [{ name: '长方形' }] })
    expect(missing.ok).toBe(false)

    const extra = validateWithSchema(KpEnhanceResponseSchema, { ...valid, extra: 1 })
    expect(extra.ok).toBe(false)
    if (!extra.ok) expect(extra.errors.length).toBeGreaterThan(0)
  })
})

describe('OpenAI 兼容适配器', () => {
  it('正常响应：带上 Authorization 与模型参数，返回文本与模型名', async () => {
    const server = await startMockModelServer(({ res }) => sendChatCompletion(res, '你好，同学', 'mock-chat-v1'))
    cleanups.push(() => server.close())

    const adapter = new OpenAICompatibleAdapter(adapterConfig(server.url))
    const res = await adapter.chat({ messages: [{ role: 'user', content: '你好' }], json: true, maxTokens: 64 })
    expect(res.text).toBe('你好，同学')
    expect(res.model).toBe('mock-chat-v1')
    expect(res.latencyMs).toBeGreaterThanOrEqual(0)

    expect(server.requests).toHaveLength(1)
    const req = server.requests[0]
    expect(req.url).toBe('/v1/chat/completions')
    expect(req.headers.authorization).toBe('Bearer sk-test-key')
    expect(req.body.model).toBe('mock-chat')
    expect(req.body.response_format).toEqual({ type: 'json_object' })
    expect(req.body.max_tokens).toBe(64)
  })

  it('超时：超过 timeoutMs 后抛出 timeout 错误', async () => {
    const server = await startMockModelServer(({ res }) => {
      setTimeout(() => sendChatCompletion(res, '迟到的回复'), 400)
    })
    cleanups.push(() => server.close())

    const adapter = new OpenAICompatibleAdapter(adapterConfig(server.url, { timeoutMs: 80, maxRetries: 0 }))
    await expect(adapter.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({
      name: 'ModelError',
      code: 'timeout'
    })
  })

  it('服务端 503 自动重试后成功', async () => {
    const server = await startMockModelServer(({ index, res }) => {
      if (index === 0) {
        res.statusCode = 503
        res.end('busy')
      } else {
        sendChatCompletion(res, '重试成功')
      }
    })
    cleanups.push(() => server.close())

    const adapter = new OpenAICompatibleAdapter(adapterConfig(server.url, { maxRetries: 1 }))
    const res = await adapter.chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect(res.text).toBe('重试成功')
    expect(server.requests).toHaveLength(2)
  })

  it('401 鉴权失败不重试，直接抛出可读错误', async () => {
    const server = await startMockModelServer(({ res }) => {
      res.statusCode = 401
      res.end('invalid api key')
    })
    cleanups.push(() => server.close())

    const adapter = new OpenAICompatibleAdapter(adapterConfig(server.url, { maxRetries: 3 }))
    await expect(adapter.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({ code: 'http', status: 401 })
    expect(server.requests).toHaveLength(1)
  })

  it('外部取消：AbortSignal 触发后抛出 aborted', async () => {
    const server = await startMockModelServer(({ res }) => {
      setTimeout(() => sendChatCompletion(res, '永远不会等到'), 500)
    })
    cleanups.push(() => server.close())

    const adapter = new OpenAICompatibleAdapter(adapterConfig(server.url, { maxRetries: 2 }))
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 40)
    await expect(
      adapter.chat({ messages: [{ role: 'user', content: 'hi' }], signal: controller.signal })
    ).rejects.toMatchObject({ code: 'aborted' })
  })

  it('连接被拒绝时抛出 network 错误', async () => {
    const adapter = new OpenAICompatibleAdapter(adapterConfig('http://127.0.0.1:1/v1', { maxRetries: 0, timeoutMs: 1000 }))
    await expect(adapter.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({ code: 'network' })
  })
})

describe('ModelService：配置、密钥加密、默认切换与调用日志', () => {
  function setup(secretStore: SecretStore = new Base64TestSecretStore()) {
    const db = makeMemoryDb()
    cleanups.push(() => db.close())
    const repo = new ModelConfigRepo(db)
    const service = new ModelService({ db, repo, secretStore })
    return { db, repo, service }
  }

  it('保存配置时加密 API Key，返回 DTO 不泄露明文，日志不记录提示词', async () => {
    const server = await startMockModelServer(({ res }) => sendChatCompletion(res, '正常'))
    cleanups.push(() => server.close())
    const { db, service } = setup()

    const dto = service.save({
      name: '测试模型',
      provider: 'custom',
      baseUrl: server.url,
      apiKey: 'sk-secret-abcd',
      textModel: 'mock-chat',
      timeoutMs: 2000,
      maxRetries: 0
    })
    expect(dto.isDefault).toBe(true)
    expect(dto.hasApiKey).toBe(true)
    expect(dto.keyHint).toBe('••••abcd')
    expect(JSON.stringify(dto)).not.toContain('sk-secret-abcd')

    const raw = db.get<{ api_key_enc: string }>('SELECT api_key_enc FROM model_config WHERE id = ?', dto.id)!
    expect(raw.api_key_enc).not.toContain('sk-secret-abcd')
    expect(raw.api_key_enc.startsWith('test:')).toBe(true)

    const res = await service.chat('unit_test', { messages: [{ role: 'user', content: '敏感的学生原文不应入库' }] })
    expect(res.text).toBe('正常')

    const logs = db.all<Record<string, unknown>>('SELECT * FROM ai_call_log')
    expect(logs).toHaveLength(1)
    expect(logs[0].status).toBe('ok')
    expect(logs[0].purpose).toBe('unit_test')
    expect(JSON.stringify(logs)).not.toContain('敏感的学生原文')
    expect(server.requests[0].headers.authorization).toBe('Bearer sk-secret-abcd')
  })

  it('测试连接返回耗时与回复；失败配置返回可读错误', async () => {
    const server = await startMockModelServer(({ index, res }) => {
      if (index === 0) sendChatCompletion(res, '正常')
      else {
        res.statusCode = 500
        res.end('oops')
      }
    })
    cleanups.push(() => server.close())
    const { service } = setup()
    const okDto = service.save({
      name: 'ok',
      provider: 'custom',
      baseUrl: server.url,
      apiKey: 'k-1',
      textModel: 'mock',
      maxRetries: 0,
      timeoutMs: 2000
    })
    const ok = await service.test(okDto.id)
    expect(ok.ok).toBe(true)
    expect(ok.reply).toBe('正常')

    const badDto = service.save({
      name: 'bad',
      provider: 'custom',
      baseUrl: server.url,
      apiKey: 'k-2',
      textModel: 'mock',
      maxRetries: 0,
      timeoutMs: 2000
    })
    const bad = await service.test(badDto.id)
    expect(bad.ok).toBe(false)
    expect(bad.message).toContain('HTTP 500')
  })

  it('默认配置切换与删除后自动提升', () => {
    const { service } = setup()
    const a = service.save({ name: 'A', provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', textModel: 'm' })
    const b = service.save({ name: 'B', provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', textModel: 'm' })
    expect(a.isDefault).toBe(true)
    expect(b.isDefault).toBe(false)

    service.setDefault(b.id)
    expect(service.getDefaultRow()?.id).toBe(b.id)
    expect(service.getDTO(a.id).isDefault).toBe(false)

    service.remove(b.id)
    expect(service.getDefaultRow()?.id).toBe(a.id)
  })

  it('缺少密钥的云端配置不可用，调用抛出 no_config；错误地址被拒绝保存', async () => {
    const { service } = setup()
    expect(service.isAvailable()).toBe(false)
    await expect(service.chat('p', { messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'no_config' })

    service.save({ name: '无密钥', provider: 'openai', baseUrl: 'https://api.openai.com/v1', textModel: 'gpt-4o-mini' })
    expect(service.isAvailable()).toBe(false)
    await expect(service.chat('p', { messages: [{ role: 'user', content: 'x' }] })).rejects.toBeInstanceOf(ModelError)

    expect(() => service.save({ name: 'bad', provider: 'custom', baseUrl: 'ftp://x', textModel: 'm' })).toThrow(AppError)
  })

  it('系统加密不可用时拒绝保存 API Key', () => {
    const unavailable: SecretStore = {
      kind: 'unavailable',
      encrypt: () => {
        throw new Error('no')
      },
      decrypt: () => {
        throw new Error('no')
      },
      available: () => false
    }
    const { service } = setup(unavailable)
    expect(() =>
      service.save({ name: 'x', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1', textModel: 'm' })
    ).toThrow(/DPAPI/)
  })
})