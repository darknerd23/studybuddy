import { nowIso } from '../../util/helpers'
import type { Db } from '../connection'
import { migration001 } from './001_core'
import { migration002 } from './002_learning'
import { migration003 } from './003_review'
import { migration004 } from './004_homework'
import { migration005 } from './005_stage'
import { migration006 } from './006_coach_log'
import { migration007 } from './007_lesson'
import type { Migration } from './types'

export const migrations: Migration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007
]

export interface MigrateOptions {
  /** 数据库已有版本且存在待执行迁移时触发（用于升级前备份） */
  beforeUpgrade?: (fromVersion: number, toVersion: number) => void
  logger?: { info: (s: string, m: string, d?: unknown) => void; error: (s: string, m: string, d?: unknown) => void }
}

export interface MigrateResult {
  fromVersion: number
  toVersion: number
  applied: number[]
}

/** 顺序执行未应用的迁移；每个迁移单独事务，失败自动回滚并保持原版本号 */
export function migrate(db: Db, options: MigrateOptions = {}): MigrateResult {
  const fromVersion = db.userVersion
  const pending = migrations.filter((m) => m.version > fromVersion).sort((a, b) => a.version - b.version)
  if (pending.length === 0) return { fromVersion, toVersion: fromVersion, applied: [] }

  const targetVersion = pending[pending.length - 1].version
  if (fromVersion > 0) {
    options.beforeUpgrade?.(fromVersion, targetVersion)
  }

  const applied: number[] = []
  for (const m of pending) {
    db.tx(() => {
      db.exec(m.sql)
      db.run('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)', m.version, m.name, nowIso())
      db.userVersion = m.version
    })
    applied.push(m.version)
    options.logger?.info('db', 'migration applied', { version: m.version, name: m.name })
  }
  return { fromVersion, toVersion: db.userVersion, applied }
}

export function pendingMigrations(db: Db): Migration[] {
  const current = db.userVersion
  return migrations.filter((m) => m.version > current).sort((a, b) => a.version - b.version)
}