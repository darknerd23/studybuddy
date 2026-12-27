import type { Db, SqlParam } from '../db/connection'

export function toParam(v: unknown): SqlParam {
  if (v === undefined || v === null) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v
  return JSON.stringify(v)
}

/** 按白名单列做部分更新，避免拼接外部可控的列名 */
export function updateColumns(
  db: Db,
  table: string,
  id: string,
  patch: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const keys = Object.keys(patch).filter((k) => allowed.includes(k) && patch[k] !== undefined)
  if (keys.length === 0) return
  const sets = keys.map((k) => `${k} = ?`).join(', ')
  const values = keys.map((k) => toParam(patch[k]))
  db.run(`UPDATE ${table} SET ${sets} WHERE id = ?`, ...values, id)
}