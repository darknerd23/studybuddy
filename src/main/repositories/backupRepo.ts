import type { Db } from '../db/connection'
import { nowIso, uid } from '../util/helpers'

export interface BackupRow {
  id: string
  path: string
  size: number
  reason: string
  checksum: string | null
  created_at: string
}

export class BackupRepo {
  constructor(private readonly db: Db) {}

  insert(input: { id?: string; path: string; size: number; reason: string; checksum: string | null }): BackupRow {
    const row: BackupRow = { id: input.id ?? uid(), created_at: nowIso(), path: input.path, size: input.size, reason: input.reason, checksum: input.checksum }
    this.db.run(
      'INSERT INTO backup_record (id, path, size, reason, checksum, created_at) VALUES (?,?,?,?,?,?)',
      row.id,
      row.path,
      row.size,
      row.reason,
      row.checksum,
      row.created_at
    )
    return row
  }

  list(limit = 50): BackupRow[] {
    return this.db.all<BackupRow>('SELECT * FROM backup_record ORDER BY created_at DESC LIMIT ?', limit)
  }

  get(id: string): BackupRow | undefined {
    return this.db.get<BackupRow>('SELECT * FROM backup_record WHERE id = ?', id)
  }

  latestByReason(reason: string): BackupRow | undefined {
    return this.db.get<BackupRow>(
      'SELECT * FROM backup_record WHERE reason = ? ORDER BY created_at DESC LIMIT 1',
      reason
    )
  }

  remove(id: string): void {
    this.db.run('DELETE FROM backup_record WHERE id = ?', id)
  }
}