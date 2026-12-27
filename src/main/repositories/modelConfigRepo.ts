import type { Db } from '../db/connection'
import { updateColumns } from './helpers'

export interface ModelConfigRow {
  id: string
  name: string
  provider: string
  base_url: string
  api_key_enc: string | null
  key_hint: string | null
  text_model: string
  vision_model: string | null
  supports_vision: number
  supports_json_mode: number
  timeout_ms: number
  max_retries: number
  temperature: number
  is_default: number
  enabled: number
  created_at: string
  updated_at: string
}

export type ModelConfigPatch = Partial<
  Pick<
    ModelConfigRow,
    | 'name'
    | 'provider'
    | 'base_url'
    | 'api_key_enc'
    | 'key_hint'
    | 'text_model'
    | 'vision_model'
    | 'supports_vision'
    | 'supports_json_mode'
    | 'timeout_ms'
    | 'max_retries'
    | 'temperature'
    | 'is_default'
    | 'enabled'
  >
>

const PATCH_COLUMNS = [
  'name',
  'provider',
  'base_url',
  'api_key_enc',
  'key_hint',
  'text_model',
  'vision_model',
  'supports_vision',
  'supports_json_mode',
  'timeout_ms',
  'max_retries',
  'temperature',
  'is_default',
  'enabled'
] as const

export class ModelConfigRepo {
  constructor(private readonly db: Db) {}

  list(): ModelConfigRow[] {
    return this.db.all<ModelConfigRow>('SELECT * FROM model_config ORDER BY is_default DESC, created_at ASC')
  }

  get(id: string): ModelConfigRow | undefined {
    return this.db.get<ModelConfigRow>('SELECT * FROM model_config WHERE id = ?', id)
  }

  getDefault(): ModelConfigRow | undefined {
    return this.db.get<ModelConfigRow>(
      'SELECT * FROM model_config WHERE enabled = 1 ORDER BY is_default DESC, created_at ASC LIMIT 1'
    )
  }

  insert(row: ModelConfigRow): void {
    this.db.run(
      `INSERT INTO model_config (id, name, provider, base_url, api_key_enc, key_hint, text_model, vision_model, supports_vision, supports_json_mode, timeout_ms, max_retries, temperature, is_default, enabled, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.name,
      row.provider,
      row.base_url,
      row.api_key_enc,
      row.key_hint,
      row.text_model,
      row.vision_model,
      row.supports_vision,
      row.supports_json_mode,
      row.timeout_ms,
      row.max_retries,
      row.temperature,
      row.is_default,
      row.enabled,
      row.created_at,
      row.updated_at
    )
  }

  update(id: string, patch: ModelConfigPatch & { updated_at?: string }): void {
    updateColumns(this.db, 'model_config', id, patch as Record<string, unknown>, [...PATCH_COLUMNS, 'updated_at'])
  }

  remove(id: string): void {
    this.db.run('DELETE FROM model_config WHERE id = ?', id)
  }

  clearDefault(exceptId: string | null): void {
    if (exceptId) {
      this.db.run('UPDATE model_config SET is_default = 0 WHERE id <> ?', exceptId)
    } else {
      this.db.run('UPDATE model_config SET is_default = 0')
    }
  }
}