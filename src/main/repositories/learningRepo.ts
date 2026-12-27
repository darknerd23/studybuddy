import type { MasteryLevel } from '@shared/enums'
import type {
  CauseCode,
  Difficulty,
  MistakeSource,
  QuestionStage,
  QuestionType,
  Subject
} from '@shared/enums'
import type {
  MistakeDTO,
  MistakeListInput,
  QuestionDTO,
  SessionDTO,
  SessionStatus
} from '@shared/types'
import type { Db, SqlParam } from '../db/connection'
import { safeJsonParse } from '../util/helpers'
import { updateColumns } from './helpers'

/* ================================ 知识状态 ================================ */

export interface KnowledgeStateRow {
  kp_id: string
  mastery: number
  accuracy: number
  practice_count: number
  correct_count: number
  hint_count: number
  avg_time_sec: number
  last_practiced_at: string | null
  error_distribution_json: string | null
  updated_at: string
}

export const KNOWLEDGE_STATE_COLUMNS = [
  'mastery',
  'accuracy',
  'practice_count',
  'correct_count',
  'hint_count',
  'avg_time_sec',
  'last_practiced_at',
  'error_distribution_json',
  'updated_at'
] as const

/** 依据掌握度与练习次数给出可解释的掌握等级 */
export function masteryLevel(state: { practiceCount: number; mastery: number }): MasteryLevel {
  if (state.practiceCount <= 0) return 'not_started'
  if (state.mastery >= 0.85 && state.practiceCount >= 3) return 'mastered'
  if (state.mastery >= 0.55) return 'learning'
  return 'weak'
}

export interface KpMetaRow {
  kp_id: string
  name: string
  description: string | null
  textbook_id: string
  textbook_title: string
  subject: string
  grade: number
  /** 学段：primary/junior/senior/college/graduate（老数据为 primary） */
  stage: string
  chapter_id: string | null
  chapter_title: string | null
  textbook_ref_json: string | null
  origin: string
  review_status: string
  order_index: number
  chapter_order: number | null
}

export interface GraphRow extends KpMetaRow {
  mastery: number | null
  accuracy: number | null
  practice_count: number | null
  correct_count: number | null
  hint_count: number | null
  avg_time_sec: number | null
  last_practiced_at: string | null
  error_distribution_json: string | null
  question_count: number
}

export class KnowledgeRepo {
  constructor(private readonly db: Db) {}

  getState(kpId: string): KnowledgeStateRow | undefined {
    return this.db.get<KnowledgeStateRow>('SELECT * FROM knowledge_state WHERE kp_id = ?', kpId)
  }

  upsertState(kpId: string, input: Omit<KnowledgeStateRow, 'kp_id'>): void {
    const existing = this.getState(kpId)
    if (existing) {
      // knowledge_state 的主键是 kp_id（不是 id），按 kp_id 更新
      const sets = KNOWLEDGE_STATE_COLUMNS.map((c) => `${c} = ?`).join(', ')
      this.db.run(
        `UPDATE knowledge_state SET ${sets} WHERE kp_id = ?`,
        ...KNOWLEDGE_STATE_COLUMNS.map((c) => input[c] as SqlParam),
        kpId
      )
      return
    }
    this.db.run(
      `INSERT INTO knowledge_state (kp_id, mastery, accuracy, practice_count, correct_count, hint_count, avg_time_sec, last_practiced_at, error_distribution_json, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      kpId,
      input.mastery,
      input.accuracy,
      input.practice_count,
      input.correct_count,
      input.hint_count,
      input.avg_time_sec,
      input.last_practiced_at,
      input.error_distribution_json,
      input.updated_at
    )
  }

  addHistory(kpId: string, mastery: number, trigger: string, recordedAt: string, id: string): void {
    this.db.run(
      'INSERT INTO mastery_history (id, kp_id, mastery, trigger, recorded_at) VALUES (?,?,?,?,?)',
      id,
      kpId,
      mastery,
      trigger,
      recordedAt
    )
  }

  listGraphRows(filter: { textbookId?: string } = {}): GraphRow[] {
    const params: SqlParam[] = []
    let where = 't.deleted_at IS NULL'
    if (filter.textbookId) {
      where += ' AND t.id = ?'
      params.push(filter.textbookId)
    }
    return this.db.all<GraphRow>(
      `SELECT k.id AS kp_id, k.name, k.description, k.textbook_id, t.title AS textbook_title,
              t.subject, t.grade, t.stage, k.chapter_id, c.title AS chapter_title, c.order_index AS chapter_order,
              k.textbook_ref_json, k.origin, k.review_status, k.order_index,
              ks.mastery, ks.accuracy, ks.practice_count, ks.correct_count, ks.hint_count,
              ks.avg_time_sec, ks.last_practiced_at, ks.error_distribution_json,
              (SELECT COUNT(*) FROM question q WHERE q.kp_id = k.id AND q.status != 'disabled') AS question_count
       FROM knowledge_point k
       JOIN textbook t ON t.id = k.textbook_id
       LEFT JOIN chapter c ON c.id = k.chapter_id
       LEFT JOIN knowledge_state ks ON ks.kp_id = k.id
       WHERE ${where}
       ORDER BY t.created_at ASC, COALESCE(c.order_index, 9999) ASC, k.order_index ASC`,
      ...params
    )
  }

  getKpMeta(kpId: string): KpMetaRow | undefined {
    return this.db.get<KpMetaRow>(
      `SELECT k.id AS kp_id, k.name, k.description, k.textbook_id, t.title AS textbook_title,
              t.subject, t.grade, t.stage, k.chapter_id, c.title AS chapter_title, c.order_index AS chapter_order,
              k.textbook_ref_json, k.origin, k.review_status, k.order_index
       FROM knowledge_point k
       JOIN textbook t ON t.id = k.textbook_id
       LEFT JOIN chapter c ON c.id = k.chapter_id
       WHERE k.id = ? AND t.deleted_at IS NULL`,
      kpId
    )
  }

  /** 可练习知识点（来自未删除且解析完成的教材），按“薄弱优先”排序 */
  listPracticeKps(filter: { textbookId?: string } = {}): GraphRow[] {
    const rows = this.listGraphRows(filter).filter((r) => r.textbook_title)
    const priority = (r: GraphRow): number => {
      const pc = Number(r.practice_count ?? 0)
      const m = Number(r.mastery ?? 0.3)
      if (pc === 0) return 0.15 + m * 0.1
      return m
    }
    return rows.sort((a, b) => priority(a) - priority(b))
  }

  counts(): { totalKps: number; practiced: number; mastered: number; weak: number; avgMastery: number } {
    const rows = this.listGraphRows()
    let practiced = 0
    let mastered = 0
    let weak = 0
    let sum = 0
    for (const r of rows) {
      const pc = Number(r.practice_count ?? 0)
      const m = Number(r.mastery ?? 0.3)
      const level = masteryLevel({ practiceCount: pc, mastery: m })
      if (pc > 0) practiced++
      if (level === 'mastered') mastered++
      if (level === 'weak') weak++
      sum += pc > 0 ? m : 0
    }
    return {
      totalKps: rows.length,
      practiced,
      mastered,
      weak,
      avgMastery: rows.length === 0 ? 0 : Math.round((sum / rows.length) * 100) / 100
    }
  }
}

/* ================================= 题目 ================================= */

export interface QuestionRow {
  id: string
  textbook_id: string | null
  chapter_id: string | null
  kp_id: string | null
  batch_id: string | null
  source: string
  type: string
  stem: string
  options_json: string | null
  answer: string
  explanation: string | null
  steps_json: string | null
  difficulty: string
  est_seconds: number
  textbook_ref_json: string | null
  stage: string
  order_index: number
  content_hash: string
  variant_of_question_id: string | null
  variant_group_id: string | null
  status: string
  audit_status: string
  model_used: string | null
  created_at: string
  updated_at: string
}

export interface QuestionRowWithKp extends QuestionRow {
  kp_name?: string | null
}

export interface QuestionBatchRow {
  id: string
  mode: string
  params_json: string
  kp_ids_json: string | null
  ordered_ids_json: string | null
  status: string
  fallback_used: number
  model_used: string | null
  created_at: string
  updated_at: string
}

export const QUESTION_COLUMNS = [
  'status',
  'audit_status',
  'stem',
  'options_json',
  'answer',
  'explanation',
  'steps_json',
  'variant_of_question_id',
  'variant_group_id',
  'updated_at'
] as const

export function questionRowToDTO(row: QuestionRowWithKp): QuestionDTO {
  return {
    id: row.id,
    textbookId: row.textbook_id,
    chapterId: row.chapter_id,
    kpId: row.kp_id,
    kpName: row.kp_name ?? null,
    source: (row.source as QuestionDTO['source']) ?? 'template',
    type: row.type as QuestionType,
    stem: row.stem,
    options: safeJsonParse<string[] | null>(row.options_json, null),
    answer: row.answer,
    explanation: row.explanation,
    steps: safeJsonParse<string[]>(row.steps_json, []),
    difficulty: row.difficulty as Difficulty,
    estSeconds: row.est_seconds,
    textbookRef: safeJsonParse(row.textbook_ref_json, null),
    stage: row.stage as QuestionStage,
    status: row.status as QuestionDTO['status'],
    auditStatus: row.audit_status as QuestionDTO['auditStatus'],
    variantOfQuestionId: row.variant_of_question_id,
    createdAt: row.created_at
  }
}

export class QuestionRepo {
  constructor(private readonly db: Db) {}

  insertBatch(row: QuestionBatchRow): void {
    this.db.run(
      `INSERT INTO question_batch (id, mode, params_json, kp_ids_json, ordered_ids_json, status, fallback_used, model_used, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.mode,
      row.params_json,
      row.kp_ids_json,
      row.ordered_ids_json,
      row.status,
      row.fallback_used,
      row.model_used,
      row.created_at,
      row.updated_at
    )
  }

  updateBatch(id: string, patch: Partial<QuestionBatchRow>): void {
    updateColumns(
      this.db,
      'question_batch',
      id,
      patch as Record<string, unknown>,
      ['params_json', 'kp_ids_json', 'ordered_ids_json', 'status', 'fallback_used', 'model_used', 'updated_at']
    )
  }

  getBatch(id: string): QuestionBatchRow | undefined {
    return this.db.get<QuestionBatchRow>('SELECT * FROM question_batch WHERE id = ?', id)
  }

  insertQuestion(row: QuestionRow): void {
    this.db.run(
      `INSERT INTO question (id, textbook_id, chapter_id, kp_id, batch_id, source, type, stem, options_json, answer, explanation, steps_json, difficulty, est_seconds, textbook_ref_json, stage, order_index, content_hash, variant_of_question_id, variant_group_id, status, audit_status, model_used, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.textbook_id,
      row.chapter_id,
      row.kp_id,
      row.batch_id,
      row.source,
      row.type,
      row.stem,
      row.options_json,
      row.answer,
      row.explanation,
      row.steps_json,
      row.difficulty,
      row.est_seconds,
      row.textbook_ref_json,
      row.stage,
      row.order_index,
      row.content_hash,
      row.variant_of_question_id,
      row.variant_group_id,
      row.status,
      row.audit_status,
      row.model_used,
      row.created_at,
      row.updated_at
    )
  }

  getQuestion(id: string): QuestionRowWithKp | undefined {
    return this.db.get<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id WHERE q.id = ?`,
      id
    )
  }

  listByBatch(batchId: string): QuestionRowWithKp[] {
    return this.db.all<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE q.batch_id = ? ORDER BY q.order_index ASC`,
      batchId
    )
  }

  listByIds(ids: string[]): QuestionRowWithKp[] {
    if (ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(',')
    const rows = this.db.all<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE q.id IN (${placeholders})`,
      ...ids
    )
    const map = new Map(rows.map((r) => [r.id, r]))
    return ids.map((id) => map.get(id)).filter((r): r is QuestionRowWithKp => !!r)
  }

  list(filter: {
    textbookId?: string
    kpId?: string
    status?: string
    auditStatus?: string
    limit?: number
  }): QuestionRowWithKp[] {
    const where: string[] = ['q.kp_id IS NOT NULL']
    const params: SqlParam[] = []
    if (filter.textbookId) {
      where.push('q.textbook_id = ?')
      params.push(filter.textbookId)
    }
    if (filter.kpId) {
      where.push('q.kp_id = ?')
      params.push(filter.kpId)
    }
    if (filter.status) {
      where.push('q.status = ?')
      params.push(filter.status)
    }
    if (filter.auditStatus) {
      where.push('q.audit_status = ?')
      params.push(filter.auditStatus)
    }
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100))
    return this.db.all<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC, q.order_index ASC LIMIT ${limit}`,
      ...params
    )
  }

  findByContentHash(hash: string): QuestionRowWithKp | undefined {
    return this.db.get<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE q.content_hash = ? AND q.status != 'disabled' LIMIT 1`,
      hash
    )
  }

  /** 管理员已停用的同内容题目：生成时必须跳过，避免停用的题换个 id 又回到题库 */
  findDisabledByContentHash(hash: string): QuestionRowWithKp | undefined {
    return this.db.get<QuestionRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM question q LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE q.content_hash = ? AND q.status = 'disabled' LIMIT 1`,
      hash
    )
  }

  countByKp(kpId: string): number {
    const row = this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM question WHERE kp_id = ? AND status != 'disabled'",
      kpId
    )
    return Number(row?.c ?? 0)
  }

  countPendingAudit(): number {
    const row = this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM question WHERE audit_status = 'pending' AND status != 'disabled'"
    )
    return Number(row?.c ?? 0)
  }

  update(id: string, patch: Partial<Pick<QuestionRow, (typeof QUESTION_COLUMNS)[number]>>): void {
    updateColumns(this.db, 'question', id, patch as Record<string, unknown>, QUESTION_COLUMNS)
  }

  disableByBatch(batchId: string, now: string): void {
    this.db.run(
      "UPDATE question SET status = 'disabled', updated_at = ? WHERE batch_id = ? AND status != 'disabled'",
      now,
      batchId
    )
  }

  /** 永久删除题目（只删除已停用 / 已拒绝的题，避免误删还在用的题） */
  deleteByIds(ids: string[]): number {
    if (ids.length === 0) return 0
    const placeholders = ids.map(() => '?').join(',')
    const before = this.db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM question WHERE id IN (${placeholders}) AND (status != 'approved' OR audit_status = 'rejected')`,
      ...ids
    )
    this.db.run(
      `DELETE FROM question WHERE id IN (${placeholders}) AND (status != 'approved' OR audit_status = 'rejected')`,
      ...ids
    )
    return Number(before?.c ?? 0)
  }
}

/* =============================== 练习会话 =============================== */

export interface SessionRow {
  id: string
  mode: string
  batch_id: string | null
  grade: number | null
  subject: string | null
  chapter_id: string | null
  kp_ids_json: string | null
  status: string
  current_index: number
  total_count: number
  correct_count: number
  hint_total: number
  elapsed_sec: number
  resume_state_json: string | null
  started_at: string
  ended_at: string | null
  updated_at: string
}

export const SESSION_COLUMNS = [
  'status',
  'current_index',
  'total_count',
  'correct_count',
  'hint_total',
  'elapsed_sec',
  'resume_state_json',
  'ended_at',
  'updated_at'
] as const

export interface AnswerRow {
  id: string
  session_id: string
  question_id: string
  kp_id: string | null
  answer_text: string | null
  is_correct: number
  score: number
  time_spent_sec: number
  hint_count: number
  hints_viewed_json: string | null
  cause_code: string | null
  self_reflection: string | null
  ai_feedback: string | null
  graded_by: string
  grading_confidence: number | null
  created_at: string
}

export function sessionRowToDTO(row: SessionRow): SessionDTO {
  return {
    id: row.id,
    mode: (row.mode as SessionDTO['mode']) ?? 'practice',
    batchId: row.batch_id,
    grade: row.grade,
    subject: row.subject,
    chapterId: row.chapter_id,
    kpIds: safeJsonParse<string[]>(row.kp_ids_json, []),
    status: (row.status as SessionStatus) ?? 'in_progress',
    currentIndex: row.current_index,
    totalCount: row.total_count,
    correctCount: row.correct_count,
    hintTotal: row.hint_total,
    elapsedSec: row.elapsed_sec,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    updatedAt: row.updated_at
  }
}

export class PracticeRepo {
  constructor(private readonly db: Db) {}

  insertSession(row: SessionRow): void {
    this.db.run(
      `INSERT INTO practice_session (id, mode, batch_id, grade, subject, chapter_id, kp_ids_json, status, current_index, total_count, correct_count, hint_total, elapsed_sec, resume_state_json, started_at, ended_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.mode,
      row.batch_id,
      row.grade,
      row.subject,
      row.chapter_id,
      row.kp_ids_json,
      row.status,
      row.current_index,
      row.total_count,
      row.correct_count,
      row.hint_total,
      row.elapsed_sec,
      row.resume_state_json,
      row.started_at,
      row.ended_at,
      row.updated_at
    )
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.get<SessionRow>('SELECT * FROM practice_session WHERE id = ?', id)
  }

  updateSession(id: string, patch: Partial<Pick<SessionRow, (typeof SESSION_COLUMNS)[number]>>): void {
    const keys = SESSION_COLUMNS.filter((k) => patch[k] !== undefined)
    if (keys.length === 0) return
    const sets = keys.map((k) => `${k} = ?`).join(', ')
    const values = keys.map((k) => patch[k] as SqlParam)
    this.db.run(`UPDATE practice_session SET ${sets} WHERE id = ?`, ...values, id)
  }

  latestActiveSession(): SessionRow | undefined {
    return this.db.get<SessionRow>(
      "SELECT * FROM practice_session WHERE status = 'in_progress' ORDER BY updated_at DESC LIMIT 1"
    )
  }

  listSessions(limit = 20): SessionRow[] {
    const n = Math.max(1, Math.min(100, limit))
    return this.db.all<SessionRow>(`SELECT * FROM practice_session ORDER BY started_at DESC LIMIT ${n}`)
  }

  insertAnswer(row: AnswerRow): void {
    this.db.run(
      `INSERT INTO student_answer (id, session_id, question_id, kp_id, answer_text, is_correct, score, time_spent_sec, hint_count, hints_viewed_json, cause_code, self_reflection, ai_feedback, graded_by, grading_confidence, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.session_id,
      row.question_id,
      row.kp_id,
      row.answer_text,
      row.is_correct,
      row.score,
      row.time_spent_sec,
      row.hint_count,
      row.hints_viewed_json,
      row.cause_code,
      row.self_reflection,
      row.ai_feedback,
      row.graded_by,
      row.grading_confidence,
      row.created_at
    )
  }

  listAnswers(sessionId: string): AnswerRow[] {
    return this.db.all<AnswerRow>('SELECT * FROM student_answer WHERE session_id = ? ORDER BY created_at ASC', sessionId)
  }

  findAnswer(sessionId: string, questionId: string): AnswerRow | undefined {
    return this.db.get<AnswerRow>(
      'SELECT * FROM student_answer WHERE session_id = ? AND question_id = ? ORDER BY created_at DESC LIMIT 1',
      sessionId,
      questionId
    )
  }

  updateAnswerCause(answerId: string, causeCode: string | null): void {
    this.db.run('UPDATE student_answer SET cause_code = ? WHERE id = ?', causeCode, answerId)
  }
}

/* ================================= 错题 ================================= */

export interface MistakeRow {
  id: string
  question_id: string | null
  kp_id: string
  chapter_id: string | null
  textbook_id: string | null
  source: string
  stem: string
  options_json: string | null
  correct_answer: string | null
  student_answer: string | null
  analysis: string | null
  cause_code: string | null
  cause_codes_json: string | null
  difficulty: string | null
  confidence: number | null
  review_status: string
  mastery_status: string
  dedupe_key: string
  stem_hash: string
  similarity_cluster_id: string | null
  occurrence_count: number
  first_seen_at: string
  last_seen_at: string
  created_at: string
  updated_at: string
}

export interface MistakeRowWithMeta extends MistakeRow {
  kp_name?: string | null
  chapter_title?: string | null
  textbook_title?: string | null
}

export interface EvidenceRow {
  id: string
  mistake_id: string
  source: string
  student_answer_id: string | null
  extracted_question_id: string | null
  page_ref: string | null
  student_answer: string | null
  is_correct: number
  confidence: number | null
  observed_at: string
}

export const MISTAKE_COLUMNS = [
  'question_id',
  'student_answer',
  'analysis',
  'cause_code',
  'cause_codes_json',
  'confidence',
  'review_status',
  'mastery_status',
  'student_answer',
  'occurrence_count',
  'last_seen_at',
  'updated_at'
] as const

export function mistakeRowToDTO(row: MistakeRowWithMeta): MistakeDTO {
  return {
    id: row.id,
    kpId: row.kp_id,
    kpName: row.kp_name ?? null,
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title ?? null,
    textbookId: row.textbook_id,
    textbookTitle: row.textbook_title ?? null,
    source: row.source as MistakeSource,
    stem: row.stem,
    options: safeJsonParse<string[] | null>(row.options_json, null),
    correctAnswer: row.correct_answer,
    studentAnswer: row.student_answer,
    analysis: row.analysis,
    causeCode: (row.cause_code as CauseCode | null) ?? null,
    causeCodes: safeJsonParse<CauseCode[]>(row.cause_codes_json, []),
    difficulty: (row.difficulty as Difficulty | null) ?? null,
    confidence: row.confidence,
    reviewStatus: row.review_status as MistakeDTO['reviewStatus'],
    masteryStatus: row.mastery_status as MistakeDTO['masteryStatus'],
    occurrenceCount: row.occurrence_count,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at
  }
}

export class MistakeRepo {
  constructor(private readonly db: Db) {}

  private readonly baseSelect = `SELECT m.*, k.name AS kp_name, c.title AS chapter_title, t.title AS textbook_title
    FROM mistake m
    LEFT JOIN knowledge_point k ON k.id = m.kp_id
    LEFT JOIN chapter c ON c.id = m.chapter_id
    LEFT JOIN textbook t ON t.id = m.textbook_id`

  insert(row: MistakeRow): void {
    this.db.run(
      `INSERT INTO mistake (id, question_id, kp_id, chapter_id, textbook_id, source, stem, options_json, correct_answer, student_answer, analysis, cause_code, cause_codes_json, difficulty, confidence, review_status, mastery_status, dedupe_key, stem_hash, similarity_cluster_id, occurrence_count, first_seen_at, last_seen_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id,
      row.question_id,
      row.kp_id,
      row.chapter_id,
      row.textbook_id,
      row.source,
      row.stem,
      row.options_json,
      row.correct_answer,
      row.student_answer,
      row.analysis,
      row.cause_code,
      row.cause_codes_json,
      row.difficulty,
      row.confidence,
      row.review_status,
      row.mastery_status,
      row.dedupe_key,
      row.stem_hash,
      row.similarity_cluster_id,
      row.occurrence_count,
      row.first_seen_at,
      row.last_seen_at,
      row.created_at,
      row.updated_at
    )
  }

  get(id: string): MistakeRowWithMeta | undefined {
    return this.db.get<MistakeRowWithMeta>(`${this.baseSelect} WHERE m.id = ?`, id)
  }

  findByDedupeKey(dedupeKey: string): MistakeRow | undefined {
    return this.db.get<MistakeRow>('SELECT * FROM mistake WHERE dedupe_key = ?', dedupeKey)
  }

  findByQuestionId(questionId: string): MistakeRow | undefined {
    return this.db.get<MistakeRow>(
      'SELECT * FROM mistake WHERE question_id = ? AND review_status != \'ignored\' ORDER BY last_seen_at DESC LIMIT 1',
      questionId
    )
  }

  updateByKey(dedupeKey: string, patch: Record<string, unknown>): void {
    const keys = MISTAKE_COLUMNS.filter((k) => patch[k] !== undefined)
    if (keys.length === 0) return
    const sets = keys.map((k) => `${k} = ?`).join(', ')
    const values = keys.map((k) => patch[k] as SqlParam)
    this.db.run(`UPDATE mistake SET ${sets} WHERE dedupe_key = ?`, ...values, dedupeKey)
  }

  update(id: string, patch: Record<string, unknown>): void {
    const keys = MISTAKE_COLUMNS.filter((k) => patch[k] !== undefined)
    if (keys.length === 0) return
    const sets = keys.map((k) => `${k} = ?`).join(', ')
    const values = keys.map((k) => patch[k] as SqlParam)
    this.db.run(`UPDATE mistake SET ${sets} WHERE id = ?`, ...values, id)
  }

  remove(id: string): void {
    this.db.run('DELETE FROM mistake_evidence WHERE mistake_id = ?', id)
    this.db.run('DELETE FROM mistake WHERE id = ?', id)
  }

  listByIds(ids: string[]): MistakeRowWithMeta[] {
    if (ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(',')
    const rows = this.db.all<MistakeRowWithMeta>(`${this.baseSelect} WHERE m.id IN (${placeholders})`, ...ids)
    const map = new Map(rows.map((r) => [r.id, r]))
    return ids.map((id) => map.get(id)).filter((r): r is MistakeRowWithMeta => !!r)
  }

  listByKp(kpId: string, limit = 20): MistakeRowWithMeta[] {
    return this.db.all<MistakeRowWithMeta>(
      `${this.baseSelect} WHERE m.kp_id = ? AND m.review_status != 'ignored' ORDER BY m.last_seen_at DESC LIMIT ${limit}`,
      kpId
    )
  }

  list(filter: MistakeListInput = {}): MistakeRowWithMeta[] {
    const where: string[] = ['(t.deleted_at IS NULL OR t.id IS NULL)']
    const params: SqlParam[] = []
    if (!filter.includeIgnored) where.push("m.review_status != 'ignored'")
    if (filter.kpId) {
      where.push('m.kp_id = ?')
      params.push(filter.kpId)
    }
    if (filter.textbookId) {
      where.push('m.textbook_id = ?')
      params.push(filter.textbookId)
    }
    if (filter.causeCode) {
      where.push('m.cause_code = ?')
      params.push(filter.causeCode)
    }
    if (filter.masteryStatus) {
      where.push('m.mastery_status = ?')
      params.push(filter.masteryStatus)
    }
    if (filter.source) {
      where.push('m.source = ?')
      params.push(filter.source)
    }
    if (filter.keyword && filter.keyword.trim()) {
      where.push('(m.stem LIKE ? OR k.name LIKE ?)')
      const kw = `%${filter.keyword.trim()}%`
      params.push(kw, kw)
    }
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100))
    return this.db.all<MistakeRowWithMeta>(
      `${this.baseSelect} WHERE ${where.join(' AND ')}
       ORDER BY CASE m.mastery_status WHEN 'unmastered' THEN 0 WHEN 'needs_review' THEN 1 ELSE 2 END,
                m.last_seen_at DESC LIMIT ${limit}`,
      ...params
    )
  }

  countActive(): { total: number; unmastered: number } {
    // 与错题本列表口径一致：已删除教材下的错题不算，避免首页数字和错题本对不上
    const row = this.db.get<{ total: number; unmastered: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN m.mastery_status = 'unmastered' THEN 1 ELSE 0 END) AS unmastered
       FROM mistake m
       LEFT JOIN textbook t ON t.id = m.textbook_id
       WHERE m.review_status != 'ignored' AND (t.deleted_at IS NULL OR t.id IS NULL)`
    )
    return { total: Number(row?.total ?? 0), unmastered: Number(row?.unmastered ?? 0) }
  }

  addEvidence(row: EvidenceRow, now: string): void {
    this.db.run(
      'INSERT INTO mistake_evidence (id, mistake_id, source, student_answer_id, extracted_question_id, page_ref, student_answer, is_correct, confidence, observed_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      row.id,
      row.mistake_id,
      row.source,
      row.student_answer_id,
      row.extracted_question_id,
      row.page_ref,
      row.student_answer,
      row.is_correct,
      row.confidence,
      row.observed_at || now
    )
  }

  listEvidence(mistakeId: string, limit = 20): EvidenceRow[] {
    return this.db.all<EvidenceRow>(
      'SELECT * FROM mistake_evidence WHERE mistake_id = ? ORDER BY observed_at DESC LIMIT ?',
      mistakeId,
      limit
    )
  }
}