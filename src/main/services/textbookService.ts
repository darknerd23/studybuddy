import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type {
  AnalysisReport,
  ChapterDTO,
  ImportResult,
  KpRef,
  KnowledgePointDTO,
  TextbookDetail,
  TextbookSummary,
  VersionDTO
} from '@shared/types'
import {
  EDU_STAGE_LABEL,
  EDU_STAGE_MAX_GRADE,
  gradeLabelOf,
  normalizeStage,
  subjectLabel,
  type FileType,
  type ParseStatus,
  type Subject
} from '@shared/enums'
import type { Logger } from '../logging/logger'
import type { OcrEngine } from '../ocr/ocrAdapter'
import { parseDocx } from '../parsers/docx'
import { parseEpub } from '../parsers/epub'
import { parseImage } from '../parsers/image'
import { parsePdf } from '../parsers/pdf'
import { parsePptx } from '../parsers/pptx'
import {
  buildChunks,
  buildDoc,
  extractRuleKps,
  guessMeta,
  linkKpsToChunks,
  type BuiltDoc,
  type ExtractedKp
} from '../parsers/structure'
import type { ParseOutput } from '../parsers/types'
import type { JobContext, TaskQueue } from '../queue/taskQueue'
import type { AuditRepo } from '../repositories/auditRepo'
import type { JobRepo, JobRow } from '../repositories/jobRepo'
import type {
  ChapterRow,
  ChunkRow,
  KpRow,
  TextbookRepo,
  TextbookRow,
  TextbookSnapshot,
  TextbookWithCounts
} from '../repositories/textbookRepo'
import type { Db } from '../db/connection'
import { friendlyModelError, type ModelService } from '../ai/modelService'
import { AppError, CancelledError, OcrError, ParseError } from '../util/errors'
import { normalizeForCompare, nowIso, safeJsonParse, sha256File, truncate, uid } from '../util/helpers'
import type { BackupService } from './backupService'
import { enhanceWithModel } from './textbookEnhance'

const MAX_FILE_SIZE = 200 * 1024 * 1024

const EXT_TO_TYPE: Record<string, FileType> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.epub': 'epub',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.bmp': 'image'
}

export function detectFileType(ext: string): FileType | null {
  return EXT_TO_TYPE[ext.toLowerCase()] ?? null
}

function friendlyParseError(err: unknown): string {
  if (err instanceof ParseError) return err.userMessage
  if (err instanceof OcrError) return err.message
  if (err instanceof AppError) return err.message
  if (err instanceof Error && err.message) return `解析失败：${truncate(err.message, 120)}`
  return '解析失败，请稍后重试'
}

function dedupeKps(kps: ExtractedKp[], max = 150): ExtractedKp[] {
  const seen = new Set<string>()
  const out: ExtractedKp[] = []
  for (const kp of kps) {
    if (out.length >= max) break
    const key = `${kp.chapterKey ?? ''}|${normalizeForCompare(kp.name)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(kp)
  }
  return out
}

async function parseByType(tb: TextbookRow, ocr: OcrEngine): Promise<ParseOutput> {
  switch (tb.file_type) {
    case 'pdf':
      return parsePdf(tb.file_path)
    case 'docx':
      return parseDocx(tb.file_path)
    case 'pptx':
      return parsePptx(tb.file_path)
    case 'epub':
      return parseEpub(tb.file_path)
    case 'image':
      return parseImage(tb.file_path, ocr)
    default:
      throw new ParseError('UNSUPPORTED_TYPE', '暂不支持该文件类型')
  }
}

export interface TextbookServiceDeps {
  db: Db
  textbooks: TextbookRepo
  jobs: JobRepo
  queue: TaskQueue
  backups: BackupService
  audit?: AuditRepo
  modelService?: ModelService
  ocr: OcrEngine
  logger?: Logger
  textbooksDir: string
}

/** 教材服务：导入、解析任务、章节/知识点/版本管理、导出 */
export class TextbookService {
  constructor(private readonly deps: TextbookServiceDeps) {}

  registerQueueHandler(): void {
    this.deps.queue.register('parse_textbook', (job, ctx) => this.runParseJob(job, ctx))
  }

  /* --------------------------------- 查询 --------------------------------- */

  private toSummary(row: TextbookRow, counts?: { chapter_count?: number; kp_count?: number }): TextbookSummary {
    let chapterCount = counts?.chapter_count
    let kpCount = counts?.kp_count
    if (chapterCount === undefined || kpCount === undefined) {
      const c = this.deps.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM chapter WHERE textbook_id = ?', row.id)
      const k = this.deps.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM knowledge_point WHERE textbook_id = ?', row.id)
      chapterCount = Number(c?.c ?? 0)
      kpCount = Number(k?.c ?? 0)
    }
    return {
      id: row.id,
      title: row.title,
      subject: row.subject as Subject,
      grade: row.grade,
      stage: row.stage ?? 'primary',
      fileName: row.file_name,
      fileType: row.file_type as FileType,
      fileSize: row.file_size,
      pageCount: row.page_count,
      parseStatus: row.parse_status as ParseStatus,
      parseError: row.parse_error,
      analysisStatus: row.analysis_status,
      currentVersion: row.current_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      chapterCount,
      kpCount
    }
  }

  list(includeDeleted = false): TextbookSummary[] {
    const rows = this.deps.textbooks.list(includeDeleted)
    return rows.map((r) => this.toSummary(r as TextbookWithCounts, r as TextbookWithCounts))
  }

  private requireRow(id: string): TextbookRow {
    const row = this.deps.textbooks.get(id)
    if (!row) throw new AppError('NOT_FOUND', '教材不存在或已被删除')
    return row
  }

  getDetail(id: string): TextbookDetail {
    const row = this.requireRow(id)
    const chapterRows = this.deps.textbooks.listChapters(id)
    const kpRows = this.deps.textbooks.listKps(id)
    const versionRows = this.deps.textbooks.listVersions(id)
    const report = row.analysis_json ? safeJsonParse<AnalysisReport | null>(row.analysis_json, null) : null

    const chapterTitleById = new Map(chapterRows.map((c) => [c.id, c.title]))
    const chapters: ChapterDTO[] = chapterRows.map((c) => ({
      id: c.id,
      textbookId: c.textbook_id,
      parentId: c.parent_id,
      level: c.level,
      orderIndex: c.order_index,
      title: c.title,
      pageStart: c.page_start,
      pageEnd: c.page_end,
      paragraphCount: c.paragraph_count ?? 0
    }))
    const kps: KnowledgePointDTO[] = kpRows.map((k) => {
      const ref = k.textbook_ref_json ? safeJsonParse<KpRef | null>(k.textbook_ref_json, null) : null
      return {
        id: k.id,
        textbookId: k.textbook_id,
        chapterId: k.chapter_id,
        name: k.name,
        description: k.description,
        origin: k.origin === 'ai_inferred' ? 'ai_inferred' : 'textbook',
        reviewStatus: (k.review_status as KnowledgePointDTO['reviewStatus']) ?? 'pending',
        orderIndex: k.order_index,
        ref,
        chapterTitle: ref?.chapterTitle ?? (k.chapter_id ? chapterTitleById.get(k.chapter_id) ?? null : null)
      }
    })
    const versions: VersionDTO[] = versionRows.map((v) => ({
      id: v.id,
      textbookId: v.textbook_id,
      versionNo: v.version_no,
      changeSummary: v.change_summary,
      createdAt: v.created_at,
      isCurrent: v.version_no === row.current_version,
      hasSnapshot: !!v.snapshot_json
    }))
    return { textbook: this.toSummary(row), report, chapters, kps, versions }
  }

  /* --------------------------------- 导入 --------------------------------- */

  async importFromPaths(
    paths: string[],
    meta?: { stage?: string; grade?: number; subject?: string }
  ): Promise<ImportResult> {
    const result: ImportResult = { imported: [], duplicates: [], failed: [] }
    for (const rawPath of paths) {
      try {
        const row = await this.importOne(rawPath, meta)
        if (row.kind === 'imported') result.imported.push(row.summary)
        else if (row.kind === 'duplicate') result.duplicates.push(row.summary)
      } catch (err) {
        const message =
          err instanceof AppError ? err.message : err instanceof ParseError ? err.userMessage : '导入失败，请检查文件后重试'
        result.failed.push({ path: rawPath, error: message })
      }
    }
    return result
  }

  private async importOne(
    rawPath: string,
    meta?: { stage?: string; grade?: number; subject?: string }
  ): Promise<{ kind: 'imported' | 'duplicate'; summary: TextbookSummary }> {
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(rawPath)
    } catch {
      throw new AppError('BAD_FILE', '找不到文件或无法读取')
    }
    if (!stat.isFile()) throw new AppError('BAD_FILE', '不是有效的文件')
    const ext = extname(rawPath).toLowerCase()
    const fileType = detectFileType(ext)
    if (!fileType) throw new AppError('UNSUPPORTED_TYPE', `不支持的文件类型（${ext || '未知格式'}）`)
    if (stat.size === 0) throw new AppError('EMPTY_FILE', '文件内容为空')
    if (stat.size > MAX_FILE_SIZE) throw new AppError('TOO_LARGE', '文件超过 200 MB 上限')

    const hash = await sha256File(rawPath)
    const existing = this.deps.textbooks.findByHash(hash)
    if (existing) {
      if (existing.deleted_at) {
        // 重新上传已删除的同一本教材：从回收站恢复，不产生重复数据
        this.deps.textbooks.update(existing.id, { deleted_at: null })
        this.deps.audit?.insert({
          targetType: 'textbook',
          targetId: existing.id,
          action: 'restore',
          reason: '重新上传了回收站中的教材，已自动恢复'
        })
        const restored = this.deps.textbooks.get(existing.id)!
        if (restored.parse_status === 'pending' || restored.parse_status === 'parsing') {
          this.deps.textbooks.update(restored.id, { parse_status: 'pending', parse_error: null })
          this.enqueueParse(restored, restored.current_version)
        }
        return { kind: 'imported', summary: this.toSummary(this.deps.textbooks.get(existing.id)!) }
      }
      return { kind: 'duplicate', summary: this.toSummary(existing) }
    }

    const id = uid()
    const fileName = basename(rawPath)
    const title = basename(rawPath, ext).replace(/[_]+/g, ' ').trim() || '未命名教材'
    const guessed = guessMeta(title, fileName)
    const stage = normalizeStage(meta?.stage)
    const maxGrade = EDU_STAGE_MAX_GRADE[stage]
    const grade = Math.min(Math.max(1, Math.trunc(Number(meta?.grade ?? guessed.grade ?? 1)) || 1), maxGrade)
    const subject = (meta?.subject ?? '').trim() || guessed.subject || (stage === 'primary' ? 'math' : 'math')
    const dir = join(this.deps.textbooksDir, id)
    mkdirSync(dir, { recursive: true })
    const dest = join(dir, `original${ext}`)
    copyFileSync(rawPath, dest)

    const now = nowIso()
    this.deps.db.tx(() => {
      this.deps.textbooks.insert({
        id,
        title,
        subject,
        grade,
        stage,
        file_name: fileName,
        file_path: dest,
        file_hash: hash,
        file_type: fileType,
        file_size: stat.size,
        page_count: 0,
        parse_status: 'pending',
        parse_error: null,
        analysis_status: 'pending',
        analysis_json: null,
        current_version: 1,
        deleted_at: null
      })
      this.deps.textbooks.createVersion({ textbookId: id, versionNo: 1, fileHash: hash, changeSummary: '首次导入' })
      this.deps.audit?.insert({
        targetType: 'textbook',
        targetId: id,
        action: 'import',
        after: { title, fileType, size: stat.size },
        reason: '导入教材'
      })
    })
    void now

    const created = this.deps.textbooks.get(id)!
    this.enqueueParse(created, 1)
    this.deps.logger?.info('textbook', 'textbook imported', { textbookId: id, fileType, size: stat.size })
    return { kind: 'imported', summary: this.toSummary(created) }
  }

  private enqueueParse(tb: TextbookRow, versionNo: number): string {
    const key = `parse:${tb.id}:v${versionNo}`
    const existing = this.deps.jobs.getByIdempotencyKey(key)
    if (existing && ['pending', 'running', 'paused'].includes(existing.status)) return existing.id
    const { job } = this.deps.queue.enqueue({
      type: 'parse_textbook',
      payload: { textbookId: tb.id, versionNo },
      idempotencyKey: existing ? undefined : key,
      maxAttempts: 2
    })
    return job.id
  }

  /* --------------------------------- 解析 --------------------------------- */

  private async runParseJob(job: JobRow, ctx: JobContext): Promise<void> {
    const payload = safeJsonParse<{ textbookId?: string; versionNo?: number }>(job.payload_json, {})
    const textbookId = payload.textbookId ?? ''
    const tb = this.deps.textbooks.get(textbookId)
    if (!tb) throw new AppError('NOT_FOUND', '教材不存在')
    if (tb.deleted_at) {
      ctx.progress(1, '教材已删除，跳过解析')
      return
    }
    const versionNo = payload.versionNo ?? tb.current_version

    this.deps.textbooks.update(tb.id, { parse_status: 'parsing', parse_error: null, analysis_status: 'running' })
    try {
      ctx.progress(0.05, '读取文件')
      const output = await parseByType(tb, this.deps.ocr)
      ctx.checkCancelled()

      ctx.progress(0.45, '整理章节结构')
      const doc = buildDoc(output)
      const chunks = buildChunks(doc)
      const warnings = [...output.warnings]

      ctx.progress(0.6, '提取知识点')
      let kps = extractRuleKps(doc)
      let modelEnhanced = false
      let summaryText: string | null = null
      const modelService = this.deps.modelService
      if (modelService && modelService.isAvailable()) {
        try {
          const enhanced = await enhanceWithModel(modelService, { title: tb.title, doc })
          summaryText = enhanced.summary
          kps = dedupeKps([...kps, ...enhanced.kps])
          modelEnhanced = true
        } catch (err) {
          warnings.push(`AI 辅助提取未启用，已使用本地规则完成（${friendlyModelError(err)}）`)
        }
      }
      ctx.checkCancelled()

      ctx.progress(0.8, '保存分析结果')
      const now = nowIso()
      const chapterIdByKey = new Map<string, string>()
      for (const c of doc.chapters) chapterIdByKey.set(c.key, uid())

      const chapterRows: ChapterRow[] = doc.chapters.map((c) => ({
        id: chapterIdByKey.get(c.key)!,
        textbook_id: tb.id,
        parent_id: c.parentKey ? chapterIdByKey.get(c.parentKey) ?? null : null,
        level: c.level,
        order_index: c.orderIndex,
        title: c.title,
        page_start: c.pageStart,
        page_end: c.pageEnd,
        paragraph_count: c.paragraphs.length,
        summary: null,
        created_at: now
      }))

      const kpIdsByIndex = kps.map(() => uid())
      const kpRows: KpRow[] = kps.map((kp, i) => {
        const ref: KpRef = {
          page: kp.page,
          paragraph: kp.paragraph,
          quote: kp.quote,
          chapterTitle: kp.chapterTitle
        }
        return {
          id: kpIdsByIndex[i],
          textbook_id: tb.id,
          chapter_id: kp.chapterKey ? chapterIdByKey.get(kp.chapterKey) ?? null : null,
          parent_id: null,
          name: kp.name,
          description: kp.description,
          grade: tb.grade,
          subject: tb.subject,
          stage: tb.stage ?? 'primary',
          textbook_ref_json: JSON.stringify(ref),
          origin: kp.origin,
          review_status: 'pending',
          order_index: i,
          created_at: now
        }
      })

      const chunkKpLinks = linkKpsToChunks(kps, chunks)
      const chunkRows: ChunkRow[] = chunks.map((chunk, i) => ({
        id: uid(),
        textbook_id: tb.id,
        chapter_id: chapterIdByKey.get(chunk.chapterKey) ?? null,
        page: chunk.page,
        paragraph: chunk.paragraph,
        content: chunk.content,
        kp_ids_json: JSON.stringify(chunkKpLinks[i].map((idx) => kpIdsByIndex[idx])),
        created_at: now
      }))

      const report: AnalysisReport = {
        generatedAt: now,
        modelEnhanced,
        summary: summaryText,
        warnings,
        stats: {
          pages: output.pages.length,
          chapters: chapterRows.length,
          paragraphs: doc.paragraphCount,
          chunks: chunkRows.length,
          kps: kpRows.length,
          ocrUsed: output.usedOcr
        },
        guessedSubject: tb.subject as Subject,
        guessedGrade: tb.grade
      }

      this.deps.db.tx(() => {
        this.deps.textbooks.replaceContent(tb.id, { chapters: chapterRows, kps: kpRows, chunks: chunkRows })
        this.deps.textbooks.update(tb.id, {
          page_count: output.pages.length,
          parse_status: 'done',
          parse_error: null,
          analysis_status: 'done',
          analysis_json: JSON.stringify(report),
          current_version: versionNo
        })
        const snapshot: TextbookSnapshot = {
          schemaVersion: 1,
          textbook: { title: tb.title, subject: tb.subject, grade: tb.grade, pageCount: output.pages.length },
          analysis: report,
          chapters: chapterRows,
          kps: kpRows,
          chunks: chunkRows
        }
        const versionRow = this.deps.textbooks.getVersionByNo(tb.id, versionNo)
        if (versionRow) this.deps.textbooks.updateVersionSnapshot(tb.id, versionNo, snapshot)
        else
          this.deps.textbooks.createVersion({
            textbookId: tb.id,
            versionNo,
            fileHash: tb.file_hash,
            changeSummary: '解析结果',
            snapshot
          })
      })
      ctx.progress(1, '解析完成')
      this.deps.logger?.info('textbook', 'parse done', { textbookId: tb.id, versionNo, chapters: chapterRows.length, kps: kpRows.length })
    } catch (err) {
      if (err instanceof CancelledError) {
        this.deps.textbooks.update(tb.id, { parse_status: 'failed', parse_error: '解析已取消', analysis_status: 'failed' })
        throw err
      }
      const willRetry = job.attempts < job.max_attempts
      const message = friendlyParseError(err)
      this.deps.textbooks.update(tb.id, {
        parse_status: willRetry ? 'pending' : 'failed',
        parse_error: willRetry ? null : message,
        analysis_status: willRetry ? 'pending' : 'failed'
      })
      this.deps.logger?.warn('textbook', 'parse failed', { textbookId: tb.id, attempt: job.attempts, message })
      throw err
    }
  }

  /* ------------------------------ 重新解析/删除 ------------------------------ */

  reparse(id: string): { versionNo: number; jobId: string } {
    const tb = this.requireRow(id)
    if (tb.deleted_at) throw new AppError('BAD_REQUEST', '教材在回收站中，请先恢复后再重新解析')
    if (tb.parse_status === 'parsing') throw new AppError('BUSY', '这本教材正在解析中，请稍候')
    // AI 生成的教材没有源文件，重新执行的是「按大纲重写详细讲解」
    if (tb.file_type === 'ai') {
      this.deps.backups.create('pre_operation')
      this.deps.textbooks.update(id, { parse_status: 'parsing', parse_error: null, analysis_status: 'running' })
      const { job } = this.deps.queue.enqueue({
        type: 'expand_textbook',
        payload: { textbookId: id },
        maxAttempts: 2
      })
      this.deps.logger?.info('textbook', 'ai textbook re-expand scheduled', { textbookId: id })
      return { versionNo: tb.current_version, jobId: job.id }
    }
    this.deps.backups.create('pre_operation')
    const versionNo = this.deps.textbooks.maxVersionNo(id) + 1
    this.deps.db.tx(() => {
      this.deps.textbooks.createVersion({
        textbookId: id,
        versionNo,
        fileHash: tb.file_hash,
        changeSummary: tb.parse_status === 'done' ? '重新解析' : '重新解析（此前未成功）'
      })
      this.deps.textbooks.update(id, {
        current_version: versionNo,
        parse_status: 'pending',
        parse_error: null,
        analysis_status: 'pending'
      })
    })
    const jobId = this.enqueueParse(this.deps.textbooks.get(id)!, versionNo)
    this.deps.logger?.info('textbook', 'reparse scheduled', { textbookId: id, versionNo })
    return { versionNo, jobId }
  }

  softDelete(id: string): void {
    const tb = this.requireRow(id)
    if (tb.deleted_at) return
    this.deps.backups.create('pre_operation')
    this.deps.textbooks.update(id, { deleted_at: nowIso() })
    this.deps.audit?.insert({ targetType: 'textbook', targetId: id, action: 'delete', before: { title: tb.title } })
    this.deps.logger?.info('textbook', 'textbook soft deleted', { textbookId: id })
  }

  restore(id: string): TextbookSummary {
    const tb = this.requireRow(id)
    if (!tb.deleted_at) return this.toSummary(tb)
    this.deps.textbooks.update(id, { deleted_at: null })
    this.deps.audit?.insert({ targetType: 'textbook', targetId: id, action: 'restore' })
    const restored = this.deps.textbooks.get(id)!
    if (restored.parse_status === 'pending' || restored.parse_status === 'parsing') {
      this.deps.textbooks.update(id, { parse_status: 'pending', parse_error: null })
      this.enqueueParse(this.deps.textbooks.get(id)!, restored.current_version)
    }
    return this.toSummary(this.deps.textbooks.get(id)!)
  }

  /**
   * 永久删除（只对回收站里的教材开放）：连同章节、知识点、原文片段、版本、题目与错题一起清掉。
   * 学生已有的答题历史（student_answer）保留，成绩报表仍可查看。
   */
  purge(id: string): { deleted: boolean; kps: number; questions: number; mistakes: number } {
    const tb = this.requireRow(id)
    if (!tb.deleted_at) {
      throw new AppError('INVALID_STATE', '只有回收站里的教材才能永久删除，请先删除到回收站')
    }
    this.deps.backups.create('pre_operation')
    const kpIds = this.deps.textbooks.listKps(id).map((k) => k.id)
    const ph = kpIds.map(() => '?').join(',')
    const result = this.deps.db.tx(() => {
      const questionCount = kpIds.length
        ? Number(
            this.deps.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM question WHERE kp_id IN (${ph})`, ...kpIds)?.c ?? 0
          )
        : 0
      const mistakeSql = `SELECT id FROM mistake WHERE textbook_id = ?${kpIds.length ? ` OR kp_id IN (${ph})` : ''}`
      const mistakeIds = this.deps.db
        .all<{ id: string }>(mistakeSql, ...(kpIds.length ? [id, ...kpIds] : [id]))
        .map((r) => r.id)
      if (mistakeIds.length > 0) {
        const mph = mistakeIds.map(() => '?').join(',')
        this.deps.db.run(`DELETE FROM mistake_evidence WHERE mistake_id IN (${mph})`, ...mistakeIds)
        this.deps.db.run(`DELETE FROM fsrs_card WHERE mistake_id IN (${mph})`, ...mistakeIds)
        this.deps.db.run(`DELETE FROM mistake WHERE id IN (${mph})`, ...mistakeIds)
      }
      if (kpIds.length > 0) {
        this.deps.db.run(`DELETE FROM knowledge_state WHERE kp_id IN (${ph})`, ...kpIds)
        this.deps.db.run(`DELETE FROM question WHERE kp_id IN (${ph})`, ...kpIds)
        this.deps.db.run(`DELETE FROM knowledge_point WHERE id IN (${ph})`, ...kpIds)
      }
      this.deps.db.run('DELETE FROM chapter WHERE textbook_id = ?', id)
      this.deps.db.run('DELETE FROM textbook_chunk WHERE textbook_id = ?', id)
      this.deps.db.run('DELETE FROM textbook_version WHERE textbook_id = ?', id)
      this.deps.db.run('DELETE FROM textbook WHERE id = ?', id)
      return { kps: kpIds.length, questions: questionCount, mistakes: mistakeIds.length }
    })
    this.deps.audit?.insert({
      targetType: 'textbook',
      targetId: id,
      action: 'purge',
      before: { title: tb.title },
      after: result
    })
    this.deps.logger?.info('textbook', 'textbook purged', { textbookId: id, ...result })
    return { deleted: true, ...result }
  }

  restoreVersion(id: string, versionId: string): TextbookDetail {
    const tb = this.requireRow(id)
    if (tb.parse_status === 'parsing') throw new AppError('BUSY', '教材正在解析中，请稍候再恢复版本')
    const version = this.deps.textbooks.getVersion(versionId)
    if (!version || version.textbook_id !== id) throw new AppError('NOT_FOUND', '版本不存在')
    if (!version.snapshot_json) throw new AppError('BAD_REQUEST', '该版本解析未完成或没有可恢复的内容')
    const snapshot = safeJsonParse<TextbookSnapshot | null>(version.snapshot_json, null)
    if (!snapshot || !Array.isArray(snapshot.chapters)) throw new AppError('BAD_REQUEST', '版本快照已损坏，无法恢复')

    this.deps.backups.create('pre_restore')
    this.deps.db.tx(() => {
      this.deps.textbooks.replaceContent(id, {
        chapters: snapshot.chapters,
        kps: snapshot.kps,
        chunks: snapshot.chunks
      })
      this.deps.textbooks.update(id, {
        current_version: version.version_no,
        page_count: snapshot.textbook?.pageCount ?? tb.page_count,
        parse_status: 'done',
        parse_error: null,
        analysis_status: 'done',
        analysis_json: snapshot.analysis ? JSON.stringify(snapshot.analysis) : tb.analysis_json
      })
      this.deps.audit?.insert({
        targetType: 'textbook',
        targetId: id,
        action: 'restore_version',
        before: { version: tb.current_version },
        after: { version: version.version_no },
        reason: `恢复到版本 v${version.version_no}`
      })
    })
    this.deps.logger?.info('textbook', 'version restored', { textbookId: id, versionNo: version.version_no })
    return this.getDetail(id)
  }

  versions(id: string): VersionDTO[] {
    return this.getDetail(id).versions
  }

  /* --------------------------------- 导出 --------------------------------- */

  exportMarkdown(id: string, targetPath: string): string {
    const detail = this.getDetail(id)
    const chunks = this.deps.textbooks.listChunks(id)
    const chapterById = new Map(detail.chapters.map((c) => [c.id, c]))
    const lines: string[] = []
    const tb = detail.textbook
    lines.push(`# ${tb.title} · 教材分析报告`, '')
    lines.push(
      `- 学科：${subjectLabel(tb.subject)}｜学段：${EDU_STAGE_LABEL[normalizeStage(tb.stage)]}${gradeLabelOf(tb.stage, tb.grade)}｜文件类型：${tb.fileType}`
    )
    lines.push(`- 页数：${tb.pageCount}｜章节：${tb.chapterCount}｜知识点：${tb.kpCount}｜当前版本：v${tb.currentVersion}`)
    lines.push(`- 导出时间：${new Date().toLocaleString('zh-CN')}`, '')
    if (detail.report) {
      lines.push('## 分析概览', '')
      if (detail.report.summary) lines.push(detail.report.summary, '')
      if (detail.report.warnings.length > 0) {
        lines.push('提示：', ...detail.report.warnings.map((w) => `- ${w}`), '')
      }
    }
    lines.push('## 章节结构', '')
    for (const c of detail.chapters) {
      const indent = '  '.repeat(Math.max(0, c.level - 1))
      const range = c.pageStart != null ? `（第 ${c.pageStart}${c.pageEnd && c.pageEnd !== c.pageStart ? `-${c.pageEnd}` : ''} 页）` : ''
      lines.push(`${indent}- ${c.title}${range} · ${c.paragraphCount} 段`)
    }
    lines.push('', '## 知识点与教材出处', '')
    if (detail.kps.length === 0) lines.push('（暂无提取到知识点）')
    detail.kps.forEach((k, i) => {
      const ref = k.ref
      const loc = ref?.page != null ? `第 ${ref.page} 页` : ref?.paragraph != null ? `第 ${ref.paragraph} 段` : '位置未标注'
      lines.push(`${i + 1}. **${k.name}**（${k.origin === 'ai_inferred' ? 'AI 提取，已核对出处' : '规则提取'}，${loc}${ref?.chapterTitle ? `，${ref.chapterTitle}` : ''}）`)
      if (k.description) lines.push(`   - 说明：${k.description}`)
      if (ref?.quote) lines.push(`   - 原文：${ref.quote}`)
    })
    lines.push('', '## 教材原文摘录（分块）', '')
    for (const ch of chunks) {
      const chapter = ch.chapter_id ? chapterById.get(ch.chapter_id) : undefined
      lines.push(`### ${chapter?.title ?? '未分章'}${ch.page != null ? `（第 ${ch.page} 页）` : ''}`, '', ch.content, '')
    }
    writeFileSync(targetPath, lines.join('\n'), 'utf8')
    return targetPath
  }
}