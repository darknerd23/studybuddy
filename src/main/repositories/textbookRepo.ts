import type { Db } from '../db/connection'
import { nowIso, uid } from '../util/helpers'
import { updateColumns } from './helpers'

export interface TextbookRow {
  id: string
  title: string
  subject: string
  grade: number
  /** 学段：primary / junior / senior / college / graduate */
  stage: string
  file_name: string
  file_path: string
  file_hash: string
  file_type: string
  file_size: number
  page_count: number
  parse_status: string
  parse_error: string | null
  analysis_status: string
  analysis_json: string | null
  current_version: number
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export interface TextbookWithCounts extends TextbookRow {
  chapter_count: number
  kp_count: number
}

export interface ChapterRow {
  id: string
  textbook_id: string
  parent_id: string | null
  level: number
  order_index: number
  title: string
  page_start: number | null
  page_end: number | null
  paragraph_count: number
  summary: string | null
  created_at: string
}

export interface KpRow {
  id: string
  textbook_id: string
  chapter_id: string | null
  parent_id: string | null
  name: string
  description: string | null
  grade: number | null
  subject: string | null
  /** 学段（老数据为空，视为小学） */
  stage: string | null
  textbook_ref_json: string | null
  origin: string
  review_status: string
  order_index: number
  created_at: string
}

export interface ChunkRow {
  id: string
  textbook_id: string
  chapter_id: string | null
  page: number | null
  paragraph: number | null
  content: string
  kp_ids_json: string | null
  created_at: string
}

export interface VersionRow {
  id: string
  textbook_id: string
  version_no: number
  file_hash: string
  change_summary: string | null
  snapshot_json: string | null
  created_at: string
}

export interface TextbookSnapshot {
  schemaVersion: 1
  textbook: { title: string; subject: string; grade: number; pageCount: number }
  analysis: unknown
  chapters: ChapterRow[]
  kps: KpRow[]
  chunks: ChunkRow[]
}

export const TEXTBOOK_PATCH_COLUMNS = [
  'title',
  'subject',
  'grade',
  'stage',
  'page_count',
  'parse_status',
  'parse_error',
  'analysis_status',
  'analysis_json',
  'current_version',
  'deleted_at'
] as const

export class TextbookRepo {
  constructor(private readonly db: Db) {}

  insert(row: Omit<TextbookRow, 'created_at' | 'updated_at'>): TextbookRow {
    const now = nowIso()
    const full: TextbookRow = { ...row, created_at: now, updated_at: now }
    this.db.run(
      `INSERT INTO textbook (id, title, subject, grade, stage, file_name, file_path, file_hash, file_type, file_size, page_count, parse_status, parse_error, analysis_status, analysis_json, current_version, deleted_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      full.id,
      full.title,
      full.subject,
      full.grade,
      full.stage,
      full.file_name,
      full.file_path,
      full.file_hash,
      full.file_type,
      full.file_size,
      full.page_count,
      full.parse_status,
      full.parse_error,
      full.analysis_status,
      full.analysis_json,
      full.current_version,
      full.deleted_at,
      full.created_at,
      full.updated_at
    )
    return full
  }

  findByHash(hash: string): TextbookRow | undefined {
    return this.db.get<TextbookRow>('SELECT * FROM textbook WHERE file_hash = ?', hash)
  }

  get(id: string): TextbookRow | undefined {
    return this.db.get<TextbookRow>('SELECT * FROM textbook WHERE id = ?', id)
  }

  list(includeDeleted = false): TextbookWithCounts[] {
    return this.db.all<TextbookWithCounts>(
      `SELECT t.*,
         (SELECT COUNT(*) FROM chapter c WHERE c.textbook_id = t.id) AS chapter_count,
         (SELECT COUNT(*) FROM knowledge_point k WHERE k.textbook_id = t.id) AS kp_count
       FROM textbook t
       ${includeDeleted ? '' : 'WHERE t.deleted_at IS NULL'}
       ORDER BY t.deleted_at IS NOT NULL ASC, t.created_at DESC`
    )
  }

  update(id: string, patch: Partial<Pick<TextbookRow, (typeof TEXTBOOK_PATCH_COLUMNS)[number]>>): void {
    updateColumns(this.db, 'textbook', id, { ...patch, updated_at: nowIso() }, [...TEXTBOOK_PATCH_COLUMNS, 'updated_at'])
  }

  /* ------------------------------- 内容读写 ------------------------------- */

  listChapters(textbookId: string): ChapterRow[] {
    return this.db.all<ChapterRow>('SELECT * FROM chapter WHERE textbook_id = ? ORDER BY order_index ASC', textbookId)
  }

  listKps(textbookId: string): KpRow[] {
    return this.db.all<KpRow>('SELECT * FROM knowledge_point WHERE textbook_id = ? ORDER BY order_index ASC', textbookId)
  }

  listChunks(textbookId: string): ChunkRow[] {
    return this.db.all<ChunkRow>('SELECT * FROM textbook_chunk WHERE textbook_id = ? ORDER BY paragraph ASC', textbookId)
  }

  /** 追加文本块（智能生成教材时逐单元补充讲解内容） */
  insertChunks(chunks: ChunkRow[]): void {
    for (const ch of chunks) {
      this.db.run(
        'INSERT INTO textbook_chunk (id, textbook_id, chapter_id, page, paragraph, content, kp_ids_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
        ch.id,
        ch.textbook_id,
        ch.chapter_id,
        ch.page,
        ch.paragraph,
        ch.content,
        ch.kp_ids_json,
        ch.created_at
      )
    }
  }

  deleteChapterChunks(textbookId: string, chapterId: string): void {
    this.db.run('DELETE FROM textbook_chunk WHERE textbook_id = ? AND chapter_id = ?', textbookId, chapterId)
  }

  updateKp(id: string, patch: { description?: string | null; textbook_ref_json?: string | null }): void {
    updateColumns(this.db, 'knowledge_point', id, patch, ['description', 'textbook_ref_json'])
  }

  /** 整册替换章节/知识点/片段（调用方负责事务） */
  replaceContent(
    textbookId: string,
    content: { chapters: ChapterRow[]; kps: KpRow[]; chunks: ChunkRow[] }
  ): void {
    this.db.run('DELETE FROM textbook_chunk WHERE textbook_id = ?', textbookId)
    this.db.run('DELETE FROM knowledge_point WHERE textbook_id = ?', textbookId)
    this.db.run('DELETE FROM chapter WHERE textbook_id = ?', textbookId)

    for (const c of content.chapters) {
      this.db.run(
        'INSERT INTO chapter (id, textbook_id, parent_id, level, order_index, title, page_start, page_end, paragraph_count, summary, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        c.id,
        c.textbook_id,
        c.parent_id,
        c.level,
        c.order_index,
        c.title,
        c.page_start,
        c.page_end,
        c.paragraph_count ?? 0,
        c.summary,
        c.created_at
      )
    }
    for (const k of content.kps) {
      this.db.run(
        'INSERT INTO knowledge_point (id, textbook_id, chapter_id, parent_id, name, description, grade, subject, stage, textbook_ref_json, origin, review_status, order_index, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        k.id,
        k.textbook_id,
        k.chapter_id,
        k.parent_id,
        k.name,
        k.description,
        k.grade,
        k.subject,
        k.stage ?? null,
        k.textbook_ref_json,
        k.origin,
        k.review_status,
        k.order_index,
        k.created_at
      )
    }
    for (const ch of content.chunks) {
      this.db.run(
        'INSERT INTO textbook_chunk (id, textbook_id, chapter_id, page, paragraph, content, kp_ids_json, created_at) VALUES (?,?,?,?,?,?,?,?)',
        ch.id,
        ch.textbook_id,
        ch.chapter_id,
        ch.page,
        ch.paragraph,
        ch.content,
        ch.kp_ids_json,
        ch.created_at
      )
    }
  }

  /* ------------------------------- 版本管理 ------------------------------- */

  createVersion(input: {
    textbookId: string
    versionNo: number
    fileHash: string
    changeSummary?: string | null
    snapshot?: unknown
    versionId?: string
  }): VersionRow {
    const row: VersionRow = {
      id: input.versionId ?? uid(),
      textbook_id: input.textbookId,
      version_no: input.versionNo,
      file_hash: input.fileHash,
      change_summary: input.changeSummary ?? null,
      snapshot_json: input.snapshot === undefined || input.snapshot === null ? null : JSON.stringify(input.snapshot),
      created_at: nowIso()
    }
    this.db.run(
      'INSERT INTO textbook_version (id, textbook_id, version_no, file_hash, change_summary, snapshot_json, created_at) VALUES (?,?,?,?,?,?,?)',
      row.id,
      row.textbook_id,
      row.version_no,
      row.file_hash,
      row.change_summary,
      row.snapshot_json,
      row.created_at
    )
    return row
  }

  listVersions(textbookId: string): VersionRow[] {
    return this.db.all<VersionRow>(
      'SELECT * FROM textbook_version WHERE textbook_id = ? ORDER BY version_no DESC',
      textbookId
    )
  }

  getVersion(versionId: string): VersionRow | undefined {
    return this.db.get<VersionRow>('SELECT * FROM textbook_version WHERE id = ?', versionId)
  }

  getVersionByNo(textbookId: string, versionNo: number): VersionRow | undefined {
    return this.db.get<VersionRow>(
      'SELECT * FROM textbook_version WHERE textbook_id = ? AND version_no = ?',
      textbookId,
      versionNo
    )
  }

  updateVersionSnapshot(textbookId: string, versionNo: number, snapshot: unknown): void {
    this.db.run(
      'UPDATE textbook_version SET snapshot_json = ? WHERE textbook_id = ? AND version_no = ?',
      JSON.stringify(snapshot),
      textbookId,
      versionNo
    )
  }

  maxVersionNo(textbookId: string): number {
    const row = this.db.get<{ v: number }>('SELECT COALESCE(MAX(version_no), 0) AS v FROM textbook_version WHERE textbook_id = ?', textbookId)
    return Number(row?.v ?? 0)
  }

  counts(): { textbooks: number; chapters: number; kps: number } {
    const t = this.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM textbook WHERE deleted_at IS NULL')
    const c = this.db.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM chapter WHERE textbook_id IN (SELECT id FROM textbook WHERE deleted_at IS NULL)'
    )
    const k = this.db.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM knowledge_point WHERE textbook_id IN (SELECT id FROM textbook WHERE deleted_at IS NULL)'
    )
    return { textbooks: Number(t?.c ?? 0), chapters: Number(c?.c ?? 0), kps: Number(k?.c ?? 0) }
  }
}