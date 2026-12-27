import type { Db, SqlParam } from '../db/connection'
import { updateColumns } from './helpers'

export interface FsrsCardRow {
  id: string
  mistake_id: string
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  reps: number
  lapses: number
  state: number
  due_at: string
  last_review_at: string | null
  updated_at: string
  memory_state_json: string | null
}

export interface ReviewTaskRow {
  id: string
  plan_id: string
  scheduled_for: string
  batch_id: string | null
  kp_ids_json: string | null
  source_mistake_ids_json: string | null
  status: string
  completed_at: string | null
  created_at: string
}

export interface FsrsCardInput {
  id: string
  stability: number
  difficulty: number
  elapsedDays: number
  scheduledDays: number
  reps: number
  lapses: number
  state: number
  dueAt: string
  lastReviewAt: string
  memoryStateJson: string
  updatedAt: string
}

export class ReviewRepo {
  constructor(private readonly db: Db) {}

  getCard(mistakeId: string): FsrsCardRow | undefined {
    return this.db.get<FsrsCardRow>('SELECT * FROM fsrs_card WHERE mistake_id = ?', mistakeId)
  }

  upsertCard(mistakeId: string, input: FsrsCardInput): void {
    const existing = this.getCard(mistakeId)
    if (existing) {
      updateColumns(
        this.db,
        'fsrs_card',
        existing.id,
        {
          stability: input.stability,
          difficulty: input.difficulty,
          elapsed_days: input.elapsedDays,
          scheduled_days: input.scheduledDays,
          reps: input.reps,
          lapses: input.lapses,
          state: input.state,
          due_at: input.dueAt,
          last_review_at: input.lastReviewAt,
          memory_state_json: input.memoryStateJson,
          updated_at: input.updatedAt
        },
        [
          'stability',
          'difficulty',
          'elapsed_days',
          'scheduled_days',
          'reps',
          'lapses',
          'state',
          'due_at',
          'last_review_at',
          'memory_state_json',
          'updated_at'
        ]
      )
      return
    }
    this.db.run(
      `INSERT INTO fsrs_card (id, mistake_id, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, due_at, last_review_at, updated_at, memory_state_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      input.id,
      mistakeId,
      input.stability,
      input.difficulty,
      input.elapsedDays,
      input.scheduledDays,
      input.reps,
      input.lapses,
      input.state,
      input.dueAt,
      input.lastReviewAt,
      input.updatedAt,
      input.memoryStateJson
    )
  }

  /** 到期卡片（按到期时间升序） */
  listCardsDue(cutoffIso: string, limit = 200): FsrsCardRow[] {
    return this.db.all<FsrsCardRow>(
      'SELECT * FROM fsrs_card WHERE due_at <= ? ORDER BY due_at ASC LIMIT ?',
      cutoffIso,
      limit
    )
  }

  /** 尚未建立 FSRS 卡片、且仍未掌握的错题（兜底纳入复习） */
  listMistakeIdsWithoutCard(): string[] {
    const rows = this.db.all<{ id: string }>(
      `SELECT m.id FROM mistake m
       LEFT JOIN fsrs_card c ON c.mistake_id = m.id
       WHERE c.id IS NULL AND m.review_status != 'ignored' AND m.mastery_status != 'mastered'
       ORDER BY m.last_seen_at ASC`
    )
    return rows.map((r) => r.id)
  }

  listTasksByDay(dayKey: string): ReviewTaskRow[] {
    return this.db.all<ReviewTaskRow>(
      'SELECT * FROM review_task WHERE plan_id = ? AND (scheduled_for = ? OR scheduled_for LIKE ?) ORDER BY created_at ASC',
      'daily-fsrs',
      dayKey,
      `${dayKey}#%`
    )
  }

  getPendingTaskForDay(dayKey: string): ReviewTaskRow | undefined {
    return this.db.get<ReviewTaskRow>(
      `SELECT * FROM review_task WHERE plan_id = ? AND status = 'pending' AND (scheduled_for = ? OR scheduled_for LIKE ?)
       ORDER BY created_at DESC LIMIT 1`,
      'daily-fsrs',
      dayKey,
      `${dayKey}#%`
    )
  }

  getTask(id: string): ReviewTaskRow | undefined {
    return this.db.get<ReviewTaskRow>('SELECT * FROM review_task WHERE id = ?', id)
  }

  insertTask(row: ReviewTaskRow): void {
    this.db.run(
      `INSERT INTO review_task (id, plan_id, scheduled_for, batch_id, kp_ids_json, source_mistake_ids_json, status, completed_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.plan_id,
      row.scheduled_for,
      row.batch_id,
      row.kp_ids_json,
      row.source_mistake_ids_json,
      row.status,
      row.completed_at,
      row.created_at
    )
  }

  updateTask(
    id: string,
    patch: Partial<Pick<ReviewTaskRow, 'batch_id' | 'kp_ids_json' | 'source_mistake_ids_json' | 'status' | 'completed_at'>>
  ): void {
    const keys = ['batch_id', 'kp_ids_json', 'source_mistake_ids_json', 'status', 'completed_at'].filter(
      (k) => (patch as Record<string, unknown>)[k] !== undefined
    ) as (keyof typeof patch)[]
    if (keys.length === 0) return
    const sets = keys.map((k) => `${k} = ?`).join(', ')
    const values = keys.map((k) => patch[k] as SqlParam)
    this.db.run(`UPDATE review_task SET ${sets} WHERE id = ?`, ...values, id)
  }

  listTasks(limit = 20): ReviewTaskRow[] {
    const n = Math.max(1, Math.min(100, limit))
    return this.db.all<ReviewTaskRow>(`SELECT * FROM review_task ORDER BY created_at DESC LIMIT ${n}`)
  }
}