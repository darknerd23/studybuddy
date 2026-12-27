import type { Db } from '../db/connection'
import { nowIso, uid } from '../util/helpers'

export type JobStatus = 'pending' | 'running' | 'paused' | 'done' | 'failed' | 'canceled'

export interface JobRow {
  id: string
  type: string
  idempotency_key: string | null
  payload_json: string
  checkpoint_json: string | null
  status: JobStatus
  priority: number
  attempts: number
  max_attempts: number
  progress: number
  progress_text: string | null
  error_message: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
}

export class JobRepo {
  constructor(private readonly db: Db) {}

  enqueue(input: {
    type: string
    payload: unknown
    idempotencyKey?: string | null
    maxAttempts?: number
    priority?: number
  }): { job: JobRow; created: boolean } {
    const key = input.idempotencyKey ?? null
    if (key) {
      const existing = this.getByIdempotencyKey(key)
      if (existing) return { job: existing, created: false }
    }
    const now = nowIso()
    const id = uid()
    this.db.run(
      `INSERT INTO job (id, type, idempotency_key, payload_json, status, priority, attempts, max_attempts, progress, created_at, updated_at)
       VALUES (?,?,?,?, 'pending', ?, 0, ?, 0, ?, ?)`,
      id,
      input.type,
      key,
      JSON.stringify(input.payload ?? {}),
      input.priority ?? 0,
      Math.max(1, input.maxAttempts ?? 2),
      now,
      now
    )
    return { job: this.get(id)!, created: true }
  }

  get(id: string): JobRow | undefined {
    return this.db.get<JobRow>('SELECT * FROM job WHERE id = ?', id)
  }

  getByIdempotencyKey(key: string): JobRow | undefined {
    return this.db.get<JobRow>('SELECT * FROM job WHERE idempotency_key = ?', key)
  }

  list(limit = 50): JobRow[] {
    return this.db.all<JobRow>('SELECT * FROM job ORDER BY created_at DESC LIMIT ?', limit)
  }

  listActive(): JobRow[] {
    return this.db.all<JobRow>("SELECT * FROM job WHERE status IN ('pending','running','paused') ORDER BY created_at DESC")
  }

  /** 原子领取一个待执行任务（attempts + 1） */
  claimNext(): JobRow | undefined {
    return this.db.tx(() => {
      const row = this.db.get<JobRow>(
        "SELECT * FROM job WHERE status = 'pending' ORDER BY priority DESC, created_at ASC LIMIT 1"
      )
      if (!row) return undefined
      const now = nowIso()
      this.db.run(
        "UPDATE job SET status = 'running', attempts = attempts + 1, started_at = ?, updated_at = ?, error_message = NULL WHERE id = ?",
        now,
        now,
        row.id
      )
      return this.get(row.id)
    })
  }

  setProgress(id: string, progress: number, text?: string | null): void {
    this.db.run(
      'UPDATE job SET progress = ?, progress_text = ?, updated_at = ? WHERE id = ?',
      Math.max(0, Math.min(1, progress)),
      text ?? null,
      nowIso(),
      id
    )
  }

  complete(id: string): void {
    const now = nowIso()
    this.db.run("UPDATE job SET status = 'done', progress = 1, finished_at = ?, updated_at = ?, error_message = NULL WHERE id = ?", now, now, id)
  }

  /** 失败：未达到最大尝试次数则回到待执行，否则标记 failed */
  retryOrFail(id: string, errorMessage: string): JobStatus {
    const row = this.get(id)
    if (!row) return 'failed'
    const now = nowIso()
    if (row.attempts < row.max_attempts) {
      this.db.run("UPDATE job SET status = 'pending', error_message = ?, updated_at = ? WHERE id = ?", errorMessage.slice(0, 500), now, id)
      return 'pending'
    }
    this.db.run("UPDATE job SET status = 'failed', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?", errorMessage.slice(0, 500), now, now, id)
    return 'failed'
  }

  fail(id: string, errorMessage: string): void {
    const now = nowIso()
    this.db.run("UPDATE job SET status = 'failed', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?", errorMessage.slice(0, 500), now, now, id)
  }

  markCanceled(id: string): void {
    const now = nowIso()
    this.db.run("UPDATE job SET status = 'canceled', finished_at = ?, updated_at = ? WHERE id = ?", now, now, id)
  }

  setStatus(id: string, status: JobStatus): void {
    this.db.run('UPDATE job SET status = ?, updated_at = ? WHERE id = ?', status, nowIso(), id)
  }

  /** 应用启动时把上次残留的 running 任务退回 pending，便于断点续跑 */
  resetInterrupted(): number {
    const res = this.db.run("UPDATE job SET status = 'pending', started_at = NULL, progress = 0, updated_at = ? WHERE status = 'running'", nowIso())
    return res.changes
  }

  pendingCount(): number {
    const row = this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM job WHERE status IN ('pending','running')")
    return Number(row?.c ?? 0)
  }
}