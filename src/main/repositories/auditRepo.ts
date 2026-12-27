import type { Db } from '../db/connection'
import { nowIso, uid } from '../util/helpers'

export interface AuditRecordRow {
  id: string
  target_type: string
  target_id: string
  action: string
  before_json: string | null
  after_json: string | null
  reason: string | null
  created_at: string
}

export class AuditRepo {
  constructor(private readonly db: Db) {}

  insert(input: {
    targetType: string
    targetId: string
    action: string
    before?: unknown
    after?: unknown
    reason?: string
  }): string {
    const id = uid()
    this.db.run(
      'INSERT INTO parent_audit_record (id, target_type, target_id, action, before_json, after_json, reason, created_at) VALUES (?,?,?,?,?,?,?,?)',
      id,
      input.targetType,
      input.targetId,
      input.action,
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
      input.reason ?? null,
      nowIso()
    )
    return id
  }

  list(targetType?: string, targetId?: string): AuditRecordRow[] {
    if (targetType && targetId) {
      return this.db.all<AuditRecordRow>(
        'SELECT * FROM parent_audit_record WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 100',
        targetType,
        targetId
      )
    }
    return this.db.all<AuditRecordRow>('SELECT * FROM parent_audit_record ORDER BY created_at DESC LIMIT 100')
  }
}