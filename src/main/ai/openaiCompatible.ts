import { ModelError } from '../util/errors'
import { sleep } from '../util/helpers'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  signal?: AbortSignal
  json?: boolean
}

export interface ChatResponse {
  text: string
  model: string
  latencyMs: number
}

export interface AdapterConfig {
  provider: string
  baseUrl: string
  apiKey: string | null
  model: string
  timeoutMs: number
  maxRetries: number
  temperature: number
  supportsJsonMode: boolean
}

/**
 * OpenAI 兼容 HTTP 适配器：统一超时、有限重试、取消与错误分类。
 * 只负责单次对话补全；降级/熔断/日志由 ModelService 负责。
 */
export class OpenAICompatibleAdapter {
  constructor(private readonly cfg: AdapterConfig) {}

  get provider(): string {
    return this.cfg.provider
  }

  get model(): string {
    return this.cfg.model
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const url = `${this.cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const timeoutMs = req.timeoutMs ?? this.cfg.timeoutMs
    const maxAttempts = Math.max(1, this.cfg.maxRetries + 1)
    const startedAt = Date.now()

    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: req.messages,
      temperature: req.temperature ?? this.cfg.temperature,
      stream: false
    }
    if (req.maxTokens && req.maxTokens > 0) body.max_tokens = req.maxTokens
    if (req.json && this.cfg.supportsJsonMode) body.response_format = { type: 'json_object' }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.cfg.apiKey) headers.Authorization = `Bearer ${this.cfg.apiKey}`

    let lastError: ModelError = new ModelError('network', '无法连接模型服务，请检查网络或服务地址')

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      const signal = req.signal ? AbortSignal.any([req.signal, timeoutSignal]) : timeoutSignal
      try {
        const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200)
          if (res.status === 401 || res.status === 403) {
            throw new ModelError('http', '模型服务鉴权失败，请检查 API Key 是否正确', res.status)
          }
          if (res.status === 404) {
            throw new ModelError('http', '模型服务地址或模型名称不正确（HTTP 404）', res.status)
          }
          if (res.status === 429 || res.status >= 500) {
            lastError = new ModelError('http', `模型服务暂时不可用（HTTP ${res.status}）`, res.status)
            if (attempt < maxAttempts) {
              await sleep(300 * attempt)
              continue
            }
            throw lastError
          }
          const hint = detail ? `：${detail}` : ''
          throw new ModelError('http', `模型请求被拒绝（HTTP ${res.status}）${hint}`, res.status)
        }

        let data: any
        try {
          data = await res.json()
        } catch {
          lastError = new ModelError('bad_response', '模型返回内容不是合法 JSON')
          if (attempt < maxAttempts) continue
          throw lastError
        }
        const content = data?.choices?.[0]?.message?.content
        let text = ''
        if (typeof content === 'string') text = content
        else if (Array.isArray(content)) {
          text = content
            .map((part: any) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
            .join('')
        }
        if (!text.trim()) {
          lastError = new ModelError('bad_response', '模型返回了空内容')
          if (attempt < maxAttempts) continue
          throw lastError
        }
        return {
          text,
          model: typeof data?.model === 'string' ? data.model : this.cfg.model,
          latencyMs: Date.now() - startedAt
        }
      } catch (err) {
        if (err instanceof ModelError) {
          if (err.code === 'http' && err.status !== 429 && (err.status ?? 0) < 500) throw err
          lastError = err
          if (attempt >= maxAttempts) throw lastError
          continue
        }
        const name = (err as { name?: string } | null)?.name
        const isAbort = name === 'AbortError' || name === 'TimeoutError'
        if (req.signal?.aborted) {
          throw new ModelError('aborted', '请求已取消')
        }
        if (isAbort || timeoutSignal.aborted) {
          lastError = new ModelError('timeout', `模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`)
        } else {
          lastError = new ModelError('network', '无法连接模型服务，请检查网络或服务地址')
        }
        if (attempt < maxAttempts) {
          await sleep(300 * attempt)
          continue
        }
        throw lastError
      }
    }
    throw lastError
  }
}