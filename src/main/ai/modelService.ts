import type { ModelConfigDTO, ModelConfigInput, ModelTestResult } from '@shared/types'
import type { Logger } from '../logging/logger'
import type { Db } from '../db/connection'
import type { ModelConfigRepo, ModelConfigRow } from '../repositories/modelConfigRepo'
import type { SecretStore } from '../security/secretStore'
import { AppError, ModelError } from '../util/errors'
import { nowIso, sha256Text, uid } from '../util/helpers'
import { OpenAICompatibleAdapter, type ChatRequest, type ChatResponse } from './openaiCompatible'

export function friendlyModelError(err: unknown): string {
  if (err instanceof ModelError) return err.message
  if (err instanceof AppError) return err.message
  if (err instanceof Error && err.message) return `模型调用失败：${err.message.slice(0, 120)}`
  return '模型调用失败，请稍后重试'
}

export interface ModelServiceDeps {
  db: Db
  repo: ModelConfigRepo
  secretStore: SecretStore
  logger?: Logger
}

/**
 * 模型配置与调用服务：密钥加密存储、默认配置管理、调用日志（脱敏）。
 * 不依赖 Electron，可在测试中用本地 mock HTTP 服务完整验证。
 */
export class ModelService {
  constructor(private readonly deps: ModelServiceDeps) {}

  toDTO(row: ModelConfigRow): ModelConfigDTO {
    return {
      id: row.id,
      name: row.name,
      provider: row.provider,
      baseUrl: row.base_url,
      textModel: row.text_model,
      visionModel: row.vision_model,
      supportsVision: !!row.supports_vision,
      supportsJsonMode: !!row.supports_json_mode,
      timeoutMs: row.timeout_ms,
      maxRetries: row.max_retries,
      temperature: row.temperature,
      isDefault: !!row.is_default,
      enabled: !!row.enabled,
      hasApiKey: !!row.api_key_enc,
      keyHint: row.key_hint,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  list(): ModelConfigDTO[] {
    return this.deps.repo.list().map((r) => this.toDTO(r))
  }

  getDTO(id: string): ModelConfigDTO {
    const row = this.deps.repo.get(id)
    if (!row) throw new AppError('NOT_FOUND', '模型配置不存在')
    return this.toDTO(row)
  }

  getDefaultRow(): ModelConfigRow | undefined {
    return this.deps.repo.getDefault()
  }

  save(input: ModelConfigInput): ModelConfigDTO {
    const name = input.name.trim()
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
    try {
      const url = new URL(baseUrl)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol')
    } catch {
      throw new AppError('BAD_REQUEST', '模型服务地址需要是有效的 http:// 或 https:// 地址')
    }

    let apiKeyEnc: string | null | undefined
    let keyHint: string | null | undefined
    if (input.clearApiKey) {
      apiKeyEnc = null
      keyHint = null
    } else if (input.apiKey && input.apiKey.trim()) {
      const key = input.apiKey.trim()
      if (!this.deps.secretStore.available()) {
        throw new AppError('SECRET_UNAVAILABLE', '当前系统无法使用安全加密存储（DPAPI），请检查系统环境')
      }
      try {
        apiKeyEnc = this.deps.secretStore.encrypt(key)
      } catch {
        throw new AppError('SECRET_UNAVAILABLE', 'API Key 加密失败，请重试')
      }
      keyHint = '••••' + key.slice(-4)
    }

    const now = nowIso()
    return this.deps.db.tx(() => {
      if (input.id) {
        const existing = this.deps.repo.get(input.id)
        if (!existing) throw new AppError('NOT_FOUND', '模型配置不存在')
        const patch: Record<string, unknown> = {
          name,
          provider: input.provider,
          base_url: baseUrl,
          text_model: input.textModel.trim(),
          vision_model: input.visionModel?.trim() ? input.visionModel.trim() : null,
          supports_json_mode: input.supportsJsonMode === undefined ? existing.supports_json_mode : input.supportsJsonMode ? 1 : 0,
          timeout_ms: input.timeoutMs ?? existing.timeout_ms,
          max_retries: input.maxRetries ?? existing.max_retries,
          temperature: input.temperature ?? existing.temperature,
          is_default: input.isDefault === undefined ? existing.is_default : input.isDefault ? 1 : 0,
          enabled: input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
          updated_at: now
        }
        const supportsVision =
          input.supportsVision === undefined
            ? input.visionModel
              ? 1
              : existing.supports_vision
            : input.supportsVision
              ? 1
              : 0
        patch.supports_vision = supportsVision
        if (apiKeyEnc !== undefined) {
          patch.api_key_enc = apiKeyEnc
          patch.key_hint = keyHint ?? null
        }
        this.deps.repo.update(input.id, patch as any)
        if (patch.is_default === 1 && patch.enabled === 1) this.deps.repo.clearDefault(input.id)
        this.ensureDefault()
        return this.toDTO(this.deps.repo.get(input.id)!)
      }

      const isFirst = this.deps.repo.list().length === 0
      const id = uid()
      const enabled = input.enabled === undefined ? true : input.enabled
      const isDefault = input.isDefault === undefined ? isFirst : input.isDefault
      const row: ModelConfigRow = {
        id,
        name,
        provider: input.provider,
        base_url: baseUrl,
        api_key_enc: apiKeyEnc ?? null,
        key_hint: keyHint ?? null,
        text_model: input.textModel.trim(),
        vision_model: input.visionModel?.trim() ? input.visionModel.trim() : null,
        supports_vision: input.supportsVision === undefined ? (input.visionModel ? 1 : 0) : input.supportsVision ? 1 : 0,
        supports_json_mode: input.supportsJsonMode === undefined ? 1 : input.supportsJsonMode ? 1 : 0,
        timeout_ms: input.timeoutMs ?? 30000,
        max_retries: input.maxRetries ?? 2,
        temperature: input.temperature ?? 0.3,
        is_default: isDefault ? 1 : 0,
        enabled: enabled ? 1 : 0,
        created_at: now,
        updated_at: now
      }
      this.deps.repo.insert(row)
      if (row.is_default === 1) this.deps.repo.clearDefault(id)
      this.ensureDefault()
      return this.toDTO(this.deps.repo.get(id)!)
    })
  }

  remove(id: string): void {
    this.deps.db.tx(() => {
      this.deps.repo.remove(id)
      this.ensureDefault()
    })
  }

  setDefault(id: string): void {
    const row = this.deps.repo.get(id)
    if (!row) throw new AppError('NOT_FOUND', '模型配置不存在')
    if (!row.enabled) throw new AppError('BAD_REQUEST', '已停用的配置不能设为默认，请先启用')
    this.deps.db.tx(() => {
      this.deps.repo.clearDefault(id)
      this.deps.repo.update(id, { is_default: 1, updated_at: nowIso() })
    })
  }

  createAdapter(row: ModelConfigRow): OpenAICompatibleAdapter {
    let apiKey: string | null = null
    if (row.api_key_enc) {
      try {
        apiKey = this.deps.secretStore.decrypt(row.api_key_enc)
      } catch {
        throw new ModelError('no_config', '已保存的 API Key 无法解密（可能系统账户发生变化），请重新填写密钥')
      }
    }
    if (!apiKey && row.provider !== 'ollama') {
      throw new ModelError('no_config', '该模型配置缺少 API Key，请在管理中心补充')
    }
    return new OpenAICompatibleAdapter({
      provider: row.provider,
      baseUrl: row.base_url,
      apiKey,
      model: row.text_model,
      timeoutMs: row.timeout_ms,
      maxRetries: row.max_retries,
      temperature: row.temperature,
      supportsJsonMode: !!row.supports_json_mode
    })
  }

  isAvailable(): boolean {
    try {
      this.createAdapterOrThrow()
      return true
    } catch {
      return false
    }
  }

  private createAdapterOrThrow(): OpenAICompatibleAdapter {
    const row = this.getDefaultRow()
    if (!row) throw new ModelError('no_config', '尚未配置可用的模型服务')
    return this.createAdapter(row)
  }

  /** 统一调用入口：自动记录脱敏日志，异常原样抛出由调用方决定降级策略 */
  async chat(purpose: string, req: ChatRequest): Promise<ChatResponse> {
    const row = this.getDefaultRow()
    if (!row) {
      this.logCall(purpose, null, 0, 'error', 'no_config')
      throw new ModelError('no_config', '尚未配置可用的模型服务')
    }
    let adapter: OpenAICompatibleAdapter
    try {
      adapter = this.createAdapter(row)
    } catch (err) {
      this.logCall(purpose, row, 0, 'error', err instanceof ModelError ? err.code : 'error')
      throw err
    }
    const startedAt = Date.now()
    try {
      const res = await adapter.chat(req)
      this.logCall(purpose, row, res.latencyMs, 'ok')
      return res
    } catch (err) {
      this.logCall(purpose, row, Date.now() - startedAt, 'error', err instanceof ModelError ? err.code : 'error')
      throw err
    }
  }

  async test(id: string): Promise<ModelTestResult> {
    const row = this.deps.repo.get(id)
    if (!row) return { ok: false, latencyMs: 0, message: '模型配置不存在' }
    const startedAt = Date.now()
    try {
      const adapter = this.createAdapter(row)
      const res = await adapter.chat({
        messages: [{ role: 'user', content: '请只回复“正常”两个字。' }],
        temperature: 0,
        maxTokens: 16,
        timeoutMs: Math.min(row.timeout_ms, 15000)
      })
      this.logCall('test_connection', row, res.latencyMs, 'ok')
      return {
        ok: true,
        latencyMs: res.latencyMs,
        message: '连接成功',
        reply: res.text.trim().slice(0, 30)
      }
    } catch (err) {
      this.logCall('test_connection', row, Date.now() - startedAt, 'error', err instanceof ModelError ? err.code : 'error')
      return { ok: false, latencyMs: Date.now() - startedAt, message: friendlyModelError(err) }
    }
  }

  private logCall(purpose: string, row: ModelConfigRow | null, latencyMs: number, status: string, errorCode?: string): void {
    try {
      this.deps.db.run(
        'INSERT INTO ai_call_log (id, purpose, provider, model, request_hash, latency_ms, status, error_code, fallback_used, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        uid(),
        purpose,
        row?.provider ?? null,
        row?.text_model ?? null,
        sha256Text(purpose),
        latencyMs,
        status,
        errorCode ?? null,
        0,
        nowIso()
      )
    } catch (err) {
      this.deps.logger?.warn('model', 'write ai_call_log failed', err)
    }
  }

  private ensureDefault(): void {
    const rows = this.deps.repo.list()
    if (rows.length === 0) return
    const hasDefault = rows.some((r) => r.is_default === 1 && r.enabled === 1)
    if (hasDefault) return
    const candidate = rows.find((r) => r.enabled === 1)
    if (candidate) this.deps.repo.update(candidate.id, { is_default: 1, updated_at: nowIso() })
  }
}