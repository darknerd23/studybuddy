import type { Db } from '../db/connection'
import { nowIso } from '../util/helpers'

export class SettingsRepo {
  constructor(private readonly db: Db) {}

  get<T>(key: string, fallback: T): T {
    const row = this.db.get<{ value_json: string }>('SELECT value_json FROM app_setting WHERE key = ?', key)
    if (!row) return fallback
    try {
      return JSON.parse(row.value_json) as T
    } catch {
      return fallback
    }
  }

  set(key: string, value: unknown): void {
    this.db.run(
      'INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
      key,
      JSON.stringify(value),
      nowIso()
    )
  }

  del(key: string): void {
    this.db.run('DELETE FROM app_setting WHERE key = ?', key)
  }

  getAll(): Record<string, unknown> {
    const rows = this.db.all<{ key: string; value_json: string }>('SELECT key, value_json FROM app_setting')
    const out: Record<string, unknown> = {}
    for (const row of rows) {
      try {
        out[row.key] = JSON.parse(row.value_json)
      } catch {
        out[row.key] = row.value_json
      }
    }
    return out
  }

  /** 仅返回普通偏好（供渲染进程使用），过滤内部键 */
  getUserVisible(): Record<string, unknown> {
    const all = this.getAll()
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('app.') && !k.startsWith('parent.')) out[k] = v
    }
    return out
  }
}