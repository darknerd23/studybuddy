import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BackupDTO, BackupRestoreResultDTO } from '@shared/types'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { BackupRepo, BackupRow } from '../repositories/backupRepo'
import { AppError } from '../util/errors'

export type BackupReason = 'manual' | 'auto_daily' | 'pre_operation' | 'pre_migration' | 'pre_restore'

export interface BackupServiceDeps {
  db: Db
  repo: BackupRepo
  backupsDir: string
  logger?: Logger
  /** 最多保留的备份数量 */
  keep?: number
  now?: () => number
  /** 恢复旧版本备份后执行迁移（由应用上下文注入，保持备份服务本身不依赖迁移模块） */
  migrateAfterRestore?: (db: Db) => void
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0')
}

function stamp(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`
}

/** 备份服务：在线快照（VACUUM INTO）+ 记录 + 自动清理；关键操作前与每日自动备份 */
export class BackupService {
  constructor(private readonly deps: BackupServiceDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  create(reason: BackupReason, opts: { prune?: boolean } = {}): BackupRow {
    if (this.deps.db.inTransaction) throw new Error('事务进行中不能创建备份')
    mkdirSync(this.deps.backupsDir, { recursive: true })
    const ts = this.now()
    let dest = join(this.deps.backupsDir, `studybuddy-${stamp(ts)}-${reason}.db`)
    let suffix = 1
    while (existsSync(dest)) {
      dest = join(this.deps.backupsDir, `studybuddy-${stamp(ts)}-${reason}-${suffix++}.db`)
    }
    this.deps.db.backupTo(dest)
    const size = statSync(dest).size
    const checksum = createHash('sha256').update(readFileSync(dest)).digest('hex')
    const row = this.deps.repo.insert({ path: dest, size, reason, checksum })
    if (opts.prune !== false) this.prune()
    this.deps.logger?.info('backup', 'backup created', { reason, size, file: dest })
    return row
  }

  private rowToDTO(row: BackupRow): BackupDTO {
    return { id: row.id, path: row.path, size: row.size, reason: row.reason, createdAt: row.created_at }
  }

  /**
   * 从备份恢复数据库：
   * 1) 校验备份文件存在与 SHA-256 校验和，并用只读连接做 quick_check，损坏或篡改直接拒绝；
   * 2) 恢复前自动创建一份 pre_restore 备份，恢复失败时自动回滚到恢复前状态；
   * 3) 用备份文件替换数据库并重新打开，必要时执行迁移（旧版本备份也能恢复）。
   */
  restore(backupId: string): BackupRestoreResultDTO {
    if (this.deps.db.inTransaction) {
      throw new AppError('BAD_REQUEST', '当前有数据操作正在进行，请稍后再恢复备份')
    }
    const target = this.deps.repo.get(backupId)
    if (!target) throw new AppError('NOT_FOUND', '备份记录不存在或已被清理')
    if (!existsSync(target.path)) throw new AppError('NOT_FOUND', '备份文件不存在，可能已被手动删除')
    const checksum = createHash('sha256').update(readFileSync(target.path)).digest('hex')
    if (target.checksum && checksum !== target.checksum) {
      throw new AppError('CHECKSUM_MISMATCH', '备份文件校验失败，文件可能已损坏或被修改，已取消恢复')
    }
    // 只读打开验证备份本身是完好的 SQLite 数据库
    try {
      const probe = new DatabaseSync(target.path, { readOnly: true })
      try {
        const res = probe.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
        if (String(res?.quick_check ?? '') !== 'ok') throw new Error('quick_check 未通过')
      } finally {
        probe.close()
      }
    } catch (err) {
      this.deps.logger?.warn('backup', 'backup integrity check failed', err)
      throw new AppError('CORRUPT_BACKUP', '备份文件已损坏，无法恢复；当前数据未受影响')
    }

    // 恢复前备份当前数据（暂不清理旧备份，避免误删本次要用的备份文件）
    const safetyRow = this.create('pre_restore', { prune: false })
    try {
      this.deps.db.reopenFrom(target.path)
      this.deps.migrateAfterRestore?.(this.deps.db)
      // 备份快照生成时 pre_restore 记录尚未写入，这里按原 id 补记，确保恢复后列表里仍能识别并使用这份安全备份
      this.deps.repo.insert({
        id: safetyRow.id,
        path: safetyRow.path,
        size: safetyRow.size,
        reason: 'pre_restore',
        checksum: safetyRow.checksum
      })
      this.prune()
    } catch (err) {
      this.deps.logger?.error('backup', 'restore failed, rolling back to pre-restore backup', err)
      try {
        this.deps.db.reopenFrom(safetyRow.path)
      } catch (rollbackErr) {
        this.deps.logger?.error('backup', 'rollback after failed restore also failed', rollbackErr)
      }
      const msg = err instanceof Error ? `：${err.message.slice(0, 80)}` : ''
      throw new AppError('RESTORE_FAILED', `恢复备份失败${msg}，已回滚到恢复前的数据`)
    }
    const migratedTo = this.deps.db.userVersion
    this.deps.logger?.info('backup', 'backup restored', { backupId, migratedTo })
    return {
      restoredFrom: this.rowToDTO(target),
      safetyBackup: this.rowToDTO(safetyRow),
      migratedTo
    }
  }

  /** 每日首次使用时自动备份；当天已有则跳过 */
  maybeDaily(): boolean {
    const latest = this.deps.repo.latestByReason('auto_daily')
    if (latest) {
      const last = Date.parse(latest.created_at)
      if (Number.isFinite(last) && this.now() - last < 24 * 60 * 60 * 1000) return false
    }
    this.create('auto_daily')
    return true
  }

  list(limit = 50): BackupDTO[] {
    return this.deps.repo.list(limit).map((row) => this.rowToDTO(row))
  }

  private prune(): void {
    const keep = this.deps.keep ?? 15
    const rows = this.deps.repo.list(200)
    for (const row of rows.slice(keep)) {
      try {
        if (existsSync(row.path)) unlinkSync(row.path)
      } catch {
        // 文件删除失败时保留记录，下次再清理
        continue
      }
      this.deps.repo.remove(row.id)
    }
  }
}