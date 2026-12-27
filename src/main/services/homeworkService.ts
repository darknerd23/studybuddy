import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { CauseCode, Difficulty } from '@shared/enums'
import { CAUSE_LABEL } from '@shared/enums'
import type { HomeworkExtractResponse } from '@shared/schemas'
import { HomeworkExtractResponseSchema } from '@shared/schemas'
import type {
  HomeworkBatchDetailDTO,
  HomeworkBatchStatus,
  HomeworkBatchSummaryDTO,
  HomeworkImportInput,
  HomeworkImportResultDTO,
  HomeworkPageDTO,
  HomeworkQualityDTO,
  HomeworkQuestionDTO,
  HomeworkReviewInput,
  KpRef
} from '@shared/types'
import type { ModelService } from '../ai/modelService'
import { friendlyModelError } from '../ai/modelService'
import { extractJson, formatValidationErrors, validateWithSchema } from '../ai/validator'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { OcrEngine } from '../ocr/ocrAdapter'
import type { AuditRepo } from '../repositories/auditRepo'
import type { JobRow } from '../repositories/jobRepo'
import type { KnowledgeRepo, KpMetaRow, MistakeRepo } from '../repositories/learningRepo'
import { masteryLevel } from '../repositories/learningRepo'
import type { SettingsRepo } from '../repositories/settingsRepo'
import type { TaskQueue, JobContext } from '../queue/taskQueue'
import { AppError } from '../util/errors'
import { normalizeForCompare, nowIso, safeJsonParse, truncate, uid } from '../util/helpers'
import { mistakeDedupeKey, mistakeStemHash } from './grading'
import { evaluateQuality, type QualityIssue, type QualityResult } from './imageQuality'
import type { ImageInspector } from './imageQuality'
import type { ReviewService } from './reviewService'
import { localDateKey } from './reviewService'

const HOMEWORK_JOB = 'analyze_homework_batch'
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
const MAX_PHOTO_SIZE = 20 * 1024 * 1024
/** 置信度达到该阈值且判定出对错、匹配到知识点时，才允许自动进入错题本；否则一律转管理员审核 */
const AUTO_CONFIDENCE = 0.8

interface BatchRow {
  id: string
  title: string
  grade: number | null
  subject: string | null
  homework_date: string | null
  status: string
  note: string | null
  created_at: string
  updated_at: string
}

interface PhotoRow {
  id: string
  batch_id: string
  file_path: string
  file_hash: string
  dhash: string | null
  width: number | null
  height: number | null
  mime: string | null
  file_size: number
  deleted_at: string | null
  created_at: string
}

interface PageRow {
  id: string
  batch_id: string
  photo_id: string
  page_order: number
  quality_json: string | null
  passed: number
  ocr_text: string | null
  ocr_confidence: number | null
  recognition_status: string
  ocr_error?: string | null
  created_at: string
  updated_at: string
}

interface ExtractedRow {
  id: string
  page_id: string
  batch_id: string
  order_index: number
  question_text: string
  stem_hash: string
  student_answer: string | null
  correct_answer: string | null
  is_correct: number | null
  kp_id: string | null
  chapter_id: string | null
  textbook_id: string | null
  cause_code: string | null
  difficulty: string | null
  confidence: number
  textbook_ref_json: string | null
  suggestion: string | null
  grading_basis: string | null
  review_status: string
  mistake_id: string | null
  reviewed_at: string | null
  created_at: string
  updated_at: string
}

interface ExtractedRowWithKp extends ExtractedRow {
  kp_name?: string | null
}

interface GradingRow {
  id: string
  batch_id: string
  schema_version: string
  model_used: string | null
  engine: string
  confidence: number | null
  summary_json: string | null
  created_at: string
}

interface CandidateQuestion {
  questionText: string
  studentAnswer: string | null
  correctAnswer: string | null
  kpId: string | null
  isCorrect: boolean | null
  causeCode: CauseCode | null
  confidence: number
  suggestion: string | null
  gradingBasis: string
}

interface ExtractOutcome {
  questions: CandidateQuestion[]
  engine: 'ai' | 'ocr-rule'
  modelUsed: string | null
  warnings: string[]
}

export interface HomeworkServiceDeps {
  db: Db
  knowledge: KnowledgeRepo
  mistakes: MistakeRepo
  models: ModelService
  settings: SettingsRepo
  review: ReviewService
  queue: TaskQueue
  ocr: OcrEngine
  inspector: ImageInspector
  homeworkDir: string
  audit?: AuditRepo
  logger?: Logger
}

function clampConfidence(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100))
}

function kpNameBigrams(name: string): string[] {
  const t = normalizeForCompare(name)
  const out: string[] = []
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2))
  return out
}

function matchKp(text: string, rows: { kp_id: string; name: string }[]): { kpId: string; score: number } | null {
  const norm = normalizeForCompare(text)
  let best: { kpId: string; score: number } | null = null
  for (const row of rows) {
    const nameNorm = normalizeForCompare(row.name)
    if (!nameNorm) continue
    let score = 0
    if (norm.includes(nameNorm)) score = 1
    else {
      const grams = kpNameBigrams(row.name)
      if (grams.length > 0) {
        const hits = grams.filter((g) => norm.includes(g)).length
        score = hits / grams.length
      }
    }
    if (score >= 0.34 && (!best || score > best.score)) best = { kpId: row.kp_id, score }
  }
  return best
}

/**
 * 作业照片服务：
 * 上传（去重）→ 质量检测（模糊/过暗/过亮/反光/低分辨率，不合格要求重拍）→ OCR → 题目结构化
 * → 置信度路由（高置信度且判定为错才自动入错题本，低置信度一律待管理员审核）→ 错题去重合并
 */
export class HomeworkService {
  constructor(private readonly deps: HomeworkServiceDeps) {}

  registerQueueHandler(queue: TaskQueue): void {
    queue.register(HOMEWORK_JOB, (job, ctx) => this.runBatchJob(job, ctx))
  }

  /* --------------------------------- 导入照片 --------------------------------- */

  async importFromPaths(input: HomeworkImportInput): Promise<HomeworkImportResultDTO> {
    const skipped: HomeworkImportResultDTO['skipped'] = []
    const warnings: string[] = []
    const valid: string[] = []
    const seenPaths = new Set<string>()
    for (const raw of input.paths) {
      const p = raw.trim()
      if (!p || seenPaths.has(p)) continue
      seenPaths.add(p)
      if (!existsSync(p)) {
        skipped.push({ path: p, reason: '文件不存在' })
        continue
      }
      const ext = extname(p).toLowerCase()
      if (!IMAGE_EXTS.has(ext)) {
        skipped.push({ path: p, reason: '仅支持 jpg / png / webp / bmp 图片' })
        continue
      }
      let size = 0
      try {
        size = statSync(p).size
      } catch {
        skipped.push({ path: p, reason: '无法读取文件' })
        continue
      }
      if (size <= 0) {
        skipped.push({ path: p, reason: '照片文件为空' })
        continue
      }
      if (size > MAX_PHOTO_SIZE) {
        skipped.push({ path: p, reason: '单张照片不能超过 20MB' })
        continue
      }
      valid.push(p)
    }
    if (valid.length === 0) {
      throw new AppError('BAD_REQUEST', '没有可以导入的照片（支持 jpg / png / webp / bmp，单张不超过 20MB）')
    }

    const batchId = uid()
    const now = nowIso()
    const dir = join(this.deps.homeworkDir, batchId)
    const toInsert: { id: string; dest: string; hash: string; ext: string; size: number }[] = []
    const hashes = new Set<string>()
    for (const p of valid) {
      let hash = ''
      try {
        hash = createHash('sha256').update(readFileSync(p)).digest('hex')
      } catch {
        skipped.push({ path: p, reason: '读取照片内容失败' })
        continue
      }
      if (hashes.has(hash)) {
        skipped.push({ path: p, reason: '与本批其他照片内容相同，已自动跳过' })
        continue
      }
      const existing = this.deps.db.get<{ id: string; batch_id: string }>(
        'SELECT id, batch_id FROM homework_photo WHERE file_hash = ? AND deleted_at IS NULL LIMIT 1',
        hash
      )
      if (existing) {
        skipped.push({ path: p, reason: '这张照片之前已经上传过了（自动去重）' })
        continue
      }
      const id = uid()
      const ext = extname(p).toLowerCase()
      const dest = join(dir, `${id}${ext}`)
      try {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
        copyFileSync(p, dest)
      } catch (err) {
        skipped.push({ path: p, reason: '保存照片到本地失败' })
        this.deps.logger?.warn('homework', 'copy photo failed', err)
        continue
      }
      hashes.add(hash)
      toInsert.push({ id, dest, hash, ext, size: statSync(dest).size })
    }
    if (toInsert.length === 0) {
      throw new AppError('DUPLICATE', '这些照片之前都已经上传过了，没有新增照片（已自动去重）')
    }

    const subject = input.subject?.trim() || this.deps.settings.get<string | null>('active_subject', null) || 'math'
    const grade = input.grade ?? this.deps.settings.get<number | null>('active_grade', null) ?? 2
    const title = input.title?.trim() || `作业照片 ${input.homeworkDate ?? localDateKey(new Date())}`
    this.deps.db.tx(() => {
      this.deps.db.run(
        'INSERT INTO homework_batch (id, title, grade, subject, homework_date, status, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        batchId,
        title,
        grade,
        subject,
        input.homeworkDate ?? localDateKey(new Date()),
        'processing',
        null,
        now,
        now
      )
      let order = 0
      for (const item of toInsert) {
        this.deps.db.run(
          'INSERT INTO homework_photo (id, batch_id, file_path, file_hash, mime, file_size, created_at) VALUES (?,?,?,?,?,?,?)',
          item.id,
          batchId,
          item.dest,
          item.hash,
          item.ext.replace('.', 'image/').replace('image/jpg', 'image/jpeg'),
          item.size,
          now
        )
        this.deps.db.run(
          'INSERT INTO homework_page (id, batch_id, photo_id, page_order, recognition_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
          uid(),
          batchId,
          item.id,
          order,
          'pending',
          now,
          now
        )
        order += 1
      }
    })
    this.deps.queue.enqueue({
      type: HOMEWORK_JOB,
      payload: { batchId },
      idempotencyKey: `homework:${batchId}`,
      maxAttempts: 2
    })
    if (skipped.length > 0) warnings.push(`已跳过 ${skipped.length} 张照片（重复或格式不符）`)
    return { batch: this.getSummary(batchId), imported: toInsert.length, skipped, warnings }
  }

  /* --------------------------------- 队列处理 --------------------------------- */

  private async runBatchJob(job: JobRow, ctx: JobContext): Promise<void> {
    const payload = safeJsonParse<{ batchId?: string }>(job.payload_json, {})
    const batchId = payload.batchId
    if (!batchId) return
    const batch = this.getBatchRow(batchId)
    if (!batch) return
    this.deps.db.run("UPDATE homework_batch SET status = 'processing', updated_at = ? WHERE id = ?", nowIso(), batchId)
    const pages = this.deps.db.all<PageRow>('SELECT * FROM homework_page WHERE batch_id = ? ORDER BY page_order ASC', batchId)
    const warnings: string[] = []
    let recognized = 0
    let needsRetake = 0
    let failed = 0
    let totalQuestions = 0
    let autoQuestions = 0
    let pendingQuestions = 0
    let autoMistakes = 0
    let engineUsed: 'ai' | 'ocr-rule' = 'ocr-rule'
    let modelUsed: string | null = null
    let confSum = 0
    let confCount = 0

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]
      ctx.checkCancelled()
      ctx.progress(Math.round((i / Math.max(1, pages.length)) * 100), `正在分析第 ${i + 1} / ${pages.length} 张照片`)
      const result = await this.processPage(page, batch, ctx)
      if (result.status === 'recognized') {
        recognized += 1
        totalQuestions += result.questionCount
        autoQuestions += result.autoCount
        pendingQuestions += result.pendingCount
        autoMistakes += result.mistakeCount
        if (result.engine === 'ai') {
          engineUsed = 'ai'
          modelUsed = result.modelUsed
        }
        if (result.ocrConfidence !== null) {
          confSum += result.ocrConfidence
          confCount += 1
        }
        warnings.push(...result.warnings)
      } else if (result.status === 'needs_retake') {
        needsRetake += 1
      } else {
        failed += 1
      }
    }

    let status: HomeworkBatchStatus = 'completed'
    if (recognized === 0 && failed === 0) status = 'needs_retake'
    else if (recognized === 0) status = 'failed'
    else if (needsRetake > 0 || failed > 0) status = 'partial'

    const now = nowIso()
    const uniqueWarnings = [...new Set(warnings)].slice(0, 8)
    const summary = {
      pages: pages.length,
      recognized,
      needsRetake,
      failed,
      totalQuestions,
      autoApproved: autoQuestions,
      pendingParent: pendingQuestions,
      autoMistakes,
      avgOcrConfidence: confCount > 0 ? Math.round((confSum / confCount) * 100) / 100 : null
    }
    this.deps.db.tx(() => {
      this.deps.db.run(
        `INSERT INTO homework_grading_result (id, batch_id, schema_version, model_used, engine, confidence, summary_json, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        uid(),
        batchId,
        'hw-v1',
        modelUsed,
        engineUsed === 'ai' ? 'ai-ocr' : 'ocr-rule',
        summary.avgOcrConfidence,
        JSON.stringify({ summary, warnings: uniqueWarnings }),
        now
      )
      this.deps.db.run('UPDATE homework_batch SET status = ?, updated_at = ? WHERE id = ?', status, now, batchId)
    })
    ctx.progress(100, '作业照片分析完成')
  }

  private async processPage(
    page: PageRow,
    batch: BatchRow,
    ctx: JobContext
  ): Promise<{
    status: 'recognized' | 'needs_retake' | 'failed_ocr'
    questionCount: number
    autoCount: number
    pendingCount: number
    mistakeCount: number
    engine: 'ai' | 'ocr-rule'
    modelUsed: string | null
    ocrConfidence: number | null
    warnings: string[]
  }> {
    const photo = this.deps.db.get<PhotoRow>('SELECT * FROM homework_photo WHERE id = ?', page.photo_id)
    const now = nowIso()
    const empty = { questionCount: 0, autoCount: 0, pendingCount: 0, mistakeCount: 0, engine: 'ocr-rule' as const, modelUsed: null, ocrConfidence: null, warnings: [] as string[] }
    if (!photo || photo.deleted_at) {
      this.deps.db.run(
        "UPDATE homework_page SET recognition_status = 'failed_ocr', ocr_error = ?, updated_at = ? WHERE id = ?",
        '照片文件不存在',
        now,
        page.id
      )
      return { ...empty, status: 'failed_ocr' }
    }

    // 1) 照片质量检测
    let quality: QualityResult
    try {
      const probe = await this.deps.inspector.probe(photo.file_path)
      quality = evaluateQuality(probe)
    } catch (err) {
      this.deps.logger?.warn('homework', 'probe image failed', err)
      this.deps.db.run(
        "UPDATE homework_page SET recognition_status = 'failed_ocr', ocr_error = ?, updated_at = ? WHERE id = ?",
        '无法读取照片，请确认图片文件未损坏后重拍',
        now,
        page.id
      )
      return { ...empty, status: 'failed_ocr' }
    }
    const qualityDTO: HomeworkQualityDTO = {
      passed: quality.passed,
      issues: quality.issues as QualityIssue[],
      advice: quality.advice,
      score: quality.score,
      metrics: {
        width: quality.metrics.width,
        height: quality.metrics.height,
        minSide: quality.metrics.minSide,
        meanLuma: quality.metrics.meanLuma,
        blurScore: quality.metrics.blurScore,
        glareRatio: quality.metrics.glareRatio
      }
    }
    // 记录图片宽高与差异哈希，便于后续相似照片识别
    this.deps.db.run(
      'UPDATE homework_photo SET width = ?, height = ?, dhash = ? WHERE id = ?',
      quality.metrics.width || null,
      quality.metrics.height || null,
      quality.metrics.dhash ?? photo.dhash,
      photo.id
    )
    if (!quality.passed) {
      this.deps.db.run(
        "UPDATE homework_page SET quality_json = ?, passed = 0, recognition_status = 'needs_retake', ocr_error = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(qualityDTO),
        quality.advice,
        now,
        page.id
      )
      return { ...empty, status: 'needs_retake' }
    }

    // 2) OCR 识别
    ctx.checkCancelled()
    let ocrText = ''
    let ocrConfidence01 = 0
    try {
      const res = await this.deps.ocr.recognize(photo.file_path)
      ocrText = String(res.text ?? '').trim()
      ocrConfidence01 = clampConfidence(Number(res.confidence ?? 0) / 100)
    } catch (err) {
      this.deps.logger?.warn('homework', 'ocr failed', err)
      this.deps.db.run(
        "UPDATE homework_page SET quality_json = ?, passed = 1, recognition_status = 'failed_ocr', ocr_error = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(qualityDTO),
        '文字识别失败，请检查文字识别引擎后再试，或重拍更清晰的照片',
        now,
        page.id
      )
      return { ...empty, status: 'failed_ocr' }
    }
    if (ocrText.replace(/\s+/g, '').length < 4) {
      this.deps.db.run(
        "UPDATE homework_page SET quality_json = ?, passed = 1, recognition_status = 'failed_ocr', ocr_error = ?, ocr_confidence = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(qualityDTO),
        '照片里没有识别到文字，可能是空白或画面过暗，请重拍后上传',
        ocrConfidence01,
        now,
        page.id
      )
      return { ...empty, status: 'failed_ocr' }
    }

    // 3) 题目结构化：模型（需授权/本地模型）优先，失败自动降级本地规则
    const kpRows = this.deps.knowledge.listGraphRows()
    const outcome = await this.extractQuestions(ocrText, ocrConfidence01, {
      subject: batch.subject ?? 'math',
      grade: batch.grade ?? 2
    }, kpRows)

    let autoCount = 0
    let pendingCount = 0
    let mistakeCount = 0
    this.deps.db.tx(() => {
      this.deps.db.run(
        "UPDATE homework_page SET quality_json = ?, passed = 1, ocr_text = ?, ocr_confidence = ?, recognition_status = 'recognized', ocr_error = NULL, updated_at = ? WHERE id = ?",
        JSON.stringify(qualityDTO),
        truncate(ocrText, 4000),
        ocrConfidence01,
        now,
        page.id
      )
      outcome.questions.forEach((cand, index) => {
        const auto = cand.confidence >= AUTO_CONFIDENCE && cand.isCorrect !== null && !!cand.kpId
        const reviewStatus = auto ? 'auto_approved' : 'pending_parent'
        const kpMeta = cand.kpId ? kpRows.find((r) => r.kp_id === cand.kpId) : undefined
        const id = uid()
        this.deps.db.run(
          `INSERT INTO extracted_homework_question (id, page_id, batch_id, order_index, question_text, stem_hash, student_answer, correct_answer, is_correct, kp_id, chapter_id, textbook_id, cause_code, difficulty, confidence, textbook_ref_json, suggestion, grading_basis, review_status, mistake_id, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id,
          page.id,
          batch.id,
          index,
          cand.questionText,
          mistakeStemHash(cand.questionText),
          cand.studentAnswer,
          cand.correctAnswer,
          cand.isCorrect === null ? null : cand.isCorrect ? 1 : 0,
          cand.kpId,
          kpMeta?.chapter_id ?? null,
          kpMeta?.textbook_id ?? null,
          cand.causeCode,
          null,
          cand.confidence,
          kpMeta?.textbook_ref_json ?? null,
          cand.suggestion,
          cand.gradingBasis,
          reviewStatus,
          null,
          now,
          now
        )
        if (auto) {
          autoCount += 1
          if (cand.isCorrect === false && cand.kpId) {
            const merged = this.upsertHomeworkMistake({
              id,
              kpId: cand.kpId,
              chapterId: kpMeta?.chapter_id ?? null,
              textbookId: kpMeta?.textbook_id ?? null,
              questionText: cand.questionText,
              studentAnswer: cand.studentAnswer,
              correctAnswer: cand.correctAnswer,
              causeCode: cand.causeCode,
              confidence: cand.confidence,
              suggestion: cand.suggestion,
              reviewStatus: 'auto_approved',
              now
            })
            this.deps.db.run('UPDATE extracted_homework_question SET mistake_id = ? WHERE id = ?', merged.id, id)
            mistakeCount += 1
          }
        } else {
          pendingCount += 1
        }
      })
      })

    return {
      status: 'recognized',
      questionCount: outcome.questions.length,
      autoCount,
      pendingCount,
      mistakeCount,
      engine: outcome.engine,
      modelUsed: outcome.modelUsed,
      ocrConfidence: ocrConfidence01,
      warnings: outcome.warnings
    }
  }

  /* --------------------------------- 题目抽取 --------------------------------- */

  private async extractQuestions(
    ocrText: string,
    ocrConfidence01: number,
    meta: { subject: string; grade: number },
    kpRows: ReturnType<KnowledgeRepo['listGraphRows']>
  ): Promise<ExtractOutcome> {
    const warnings: string[] = []
    const ruleOutcome = (): ExtractOutcome => ({
      questions: this.extractByRule(ocrText, ocrConfidence01, kpRows),
      engine: 'ocr-rule',
      modelUsed: null,
      warnings
    })
    if (!this.deps.models.isAvailable()) {
      warnings.push('未配置 AI 模型，本次使用本地 OCR + 本地规则拆分题目，需管理员逐题确认对错')
      return ruleOutcome()
    }
    const defaultRow = this.deps.models.getDefaultRow()
    const isLocalModel = defaultRow?.provider === 'ollama'
    const cloudAllowed = this.deps.settings.get<boolean>('homework_cloud_allowed', false) === true
    // 作业照片默认仅本地处理；只有本地模型，或管理员明确授权云端分析时，才把 OCR 文字发送给模型（不发送照片本身）
    if (!isLocalModel && !cloudAllowed) {
      warnings.push('未开启“作业内容云端分析”授权，已使用本地 OCR + 本地规则拆分（照片与识别文字均未上传）')
      return ruleOutcome()
    }
    const modeNote = isLocalModel ? '本地模型' : '云端模型（已授权）'
    try {
      const kpNames = kpRows
        .slice(0, 120)
        .map((r) => r.name)
        .join('、')
      const system =
        '你是一名严谨的小学老师助手，负责根据作业照片的 OCR 文字，抽取题目、学生的作答、判断对错并给出错因。' +
        '必须严格遵守：1) 只依据给出的 OCR 文字与教材知识点列表，不要编造不存在的题目；' +
        '2) 如果 OCR 文字残缺、看不清或无法确定对错，请把 isCorrect 设为 null 并把 confidence 调低（低于 0.6）；' +
        '3) kpName 只能从给定知识点列表中选择最匹配的一个，无法匹配时填空字符串；' +
        '4) causeCode 只能是 concept_unclear/misread/calculation/method_missing/careless/transfer_fail 或 null；' +
        '5) 只输出 JSON，不要 markdown，不要额外解释。'
      const user = [
        `学科：${meta.subject}，年级：${meta.grade} 年级`,
        `教材知识点列表：${kpNames || '（暂无）'}`,
        '',
        'OCR 文字（可能包含学生手写答案，识别可能有误）：',
        truncate(ocrText, 3200),
        '',
        '输出 JSON 结构：',
        '{"questions":[{"questionText":"题干","studentAnswer":"学生写的答案，没有就填空字符串","correctAnswer":"参考答案，不确定填空字符串","kpName":"知识点名称","isCorrect":true|false|null,"causeCode":"concept_unclear|misread|calculation|method_missing|careless|transfer_fail|null","suggestion":"给学生的简短提示","confidence":0.0到1.0}]}'
      ].join('\n')
      const res = await this.deps.models.chat('homework_analysis', {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        temperature: 0.2,
        maxTokens: 2000,
        timeoutMs: 60000,
        json: true
      })
      const parsed = extractJson(res.text)
      if (!parsed) throw new Error('模型输出不是合法 JSON')
      const validated = validateWithSchema<HomeworkExtractResponse>(HomeworkExtractResponseSchema, parsed)
      if (!validated.ok) throw new Error(`模型输出格式不合规：${formatValidationErrors(validated.errors).slice(0, 80)}`)
      const questions: CandidateQuestion[] = []
      for (const item of validated.value.questions) {
        const qText = item.questionText.trim()
        if (qText.length < 2) continue
        const normKpName = normalizeForCompare(item.kpName)
        const nameMatch: { kp_id: string } | null = normKpName
          ? kpRows.find((r) => normalizeForCompare(r.name) === normKpName) ?? this.bestKpByBigram(qText, kpRows)
          : this.bestKpByBigram(qText, kpRows)
        const finalConfidence = clampConfidence(Math.min(ocrConfidence01, item.confidence))
        questions.push({
          questionText: truncate(qText, 480),
          studentAnswer: item.studentAnswer.trim() ? truncate(item.studentAnswer.trim(), 280) : null,
          correctAnswer: item.correctAnswer.trim() ? truncate(item.correctAnswer.trim(), 280) : null,
          kpId: nameMatch?.kp_id ?? null,
          isCorrect: item.isCorrect,
          causeCode: (item.causeCode as CauseCode | null) ?? null,
          confidence: finalConfidence,
          suggestion: item.suggestion.trim() ? truncate(item.suggestion.trim(), 280) : null,
          gradingBasis: `AI 分析（${modeNote}，综合置信度 ${Math.round(finalConfidence * 100)}%）`
        })
      }
      if (questions.length === 0) throw new Error('模型没有抽取到任何题目')
      return { questions, engine: 'ai', modelUsed: defaultRow?.text_model ?? null, warnings }
    } catch (err) {
      const reason = err instanceof Error ? truncate(friendlyModelError(err), 80) : '模型不可用'
      warnings.push(`AI 作业分析失败（${reason}），已自动降级为本地规则拆分，题目需管理员确认`)
      this.deps.logger?.warn('homework', 'ai extract failed, fallback to rule', err)
      return ruleOutcome()
    }
  }

  private bestKpByBigram(text: string, kpRows: ReturnType<KnowledgeRepo['listGraphRows']>): { kp_id: string } | null {
    const match = matchKp(text, kpRows)
    return match ? kpRows.find((r) => r.kp_id === match.kpId) ?? null : null
  }

  /** 本地规则拆分题目：识别常见题号（1. / 1、 / (1)），置信度一律低于自动收录阈值，交给管理员审核 */
  private extractByRule(
    ocrText: string,
    ocrConfidence01: number,
    kpRows: ReturnType<KnowledgeRepo['listGraphRows']>
  ): CandidateQuestion[] {
    const lines = ocrText
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    const blocks: string[] = []
    let current = ''
    for (const line of lines) {
      if (/^(?:第?\s*)?\d{1,2}\s*[.、．)）]/.test(line) || /^[（(]\s*\d{1,2}\s*[)）]/.test(line)) {
        if (current.trim()) blocks.push(current.trim())
        current = line
      } else {
        current = current ? `${current}\n${line}` : line
      }
    }
    if (current.trim()) blocks.push(current.trim())
    if (blocks.length === 0 && ocrText.trim()) blocks.push(ocrText.trim().slice(0, 480))
    const baseConfidence = clampConfidence(Math.min(ocrConfidence01, 0.45))
    return blocks.slice(0, 30).map((block) => {
      const cleaned = block.replace(/^(?:第?\s*)?\d{1,2}\s*[.、．)）]\s*/, '').replace(/^[（(]\s*\d{1,2}\s*[)）]\s*/, '')
      const text = truncate(cleaned.trim() || block, 480)
      const matched = matchKp(text, kpRows)
      return {
        questionText: text,
        studentAnswer: null,
        correctAnswer: null,
        kpId: matched?.kpId ?? null,
        isCorrect: null,
        causeCode: null,
        confidence: baseConfidence,
        suggestion: matched
          ? '这是从照片中识别出的题目，请管理员核对学生的作答并确认对错。'
          : '未能匹配到教材知识点，请管理员核对题目并选择所属知识点。',
        gradingBasis: '本地规则拆分（未判断对错，需管理员确认）'
      }
    })
  }

  /* --------------------------------- 错题入库合并 --------------------------------- */

  private upsertHomeworkMistake(input: {
    id: string
    kpId: string
    chapterId: string | null
    textbookId: string | null
    questionText: string
    studentAnswer: string | null
    correctAnswer: string | null
    causeCode: CauseCode | null
    confidence: number
    suggestion: string | null
    reviewStatus: 'auto_approved' | 'approved' | 'pending_parent'
    now: string
  }): { id: string; merged: boolean } {
    const dedupeKey = mistakeDedupeKey(input.kpId, input.questionText)
    const stemHash = mistakeStemHash(input.questionText)
    const existing = this.deps.mistakes.findByDedupeKey(dedupeKey)
    if (existing) {
      const prevCodes = safeJsonParse<CauseCode[]>(existing.cause_codes_json, [])
      const mergedCodes = [
        ...new Set<CauseCode>([
          ...(existing.cause_code ? [existing.cause_code as CauseCode] : []),
          ...prevCodes,
          ...(input.causeCode ? [input.causeCode] : [])
        ])
      ]
      this.deps.mistakes.updateByKey(dedupeKey, {
        occurrence_count: existing.occurrence_count + 1,
        last_seen_at: input.now,
        student_answer: input.studentAnswer ?? existing.student_answer,
        correct_answer: input.correctAnswer ?? existing.correct_answer,
        cause_code: input.causeCode ?? existing.cause_code,
        cause_codes_json: JSON.stringify(mergedCodes),
        confidence: Math.max(existing.confidence ?? 0, input.confidence),
        mastery_status: 'unmastered',
        review_status:
          existing.review_status === 'ignored'
            ? 'ignored'
            : input.reviewStatus === 'approved'
              ? 'approved'
              : input.confidence >= AUTO_CONFIDENCE
                ? 'auto_approved'
                : existing.review_status,
        updated_at: input.now
      })
      const after = this.deps.mistakes.findByDedupeKey(dedupeKey)!
      this.deps.mistakes.addEvidence(
        {
          id: uid(),
          mistake_id: after.id,
          source: 'homework',
          student_answer_id: null,
          extracted_question_id: input.id,
          page_ref: null,
          student_answer: input.studentAnswer,
          is_correct: 0,
          confidence: input.confidence,
          observed_at: input.now
        },
        input.now
      )
      this.deps.review.recordAnswer({ mistakeId: after.id, rating: 'again', at: new Date(input.now) })
      return { id: after.id, merged: true }
    }
    const mistakeId = uid()
    this.deps.mistakes.insert({
      id: mistakeId,
      question_id: null,
      kp_id: input.kpId,
      chapter_id: input.chapterId,
      textbook_id: input.textbookId,
      source: 'homework',
      stem: input.questionText,
      options_json: null,
      correct_answer: input.correctAnswer,
      student_answer: input.studentAnswer,
      analysis: input.suggestion,
      cause_code: input.causeCode,
      cause_codes_json: JSON.stringify(input.causeCode ? [input.causeCode] : []),
      difficulty: null,
      confidence: input.confidence,
      review_status: input.reviewStatus === 'approved' ? 'approved' : input.confidence >= AUTO_CONFIDENCE ? 'auto_approved' : 'pending_parent',
      mastery_status: 'unmastered',
      dedupe_key: dedupeKey,
      stem_hash: stemHash,
      similarity_cluster_id: null,
      occurrence_count: 1,
      first_seen_at: input.now,
      last_seen_at: input.now,
      created_at: input.now,
      updated_at: input.now
    })
    this.deps.mistakes.addEvidence(
      {
        id: uid(),
        mistake_id: mistakeId,
        source: 'homework',
        student_answer_id: null,
        extracted_question_id: input.id,
        page_ref: null,
        student_answer: input.studentAnswer,
        is_correct: 0,
        confidence: input.confidence,
        observed_at: input.now
      },
      input.now
    )
    this.deps.review.recordAnswer({ mistakeId, rating: 'again', at: new Date(input.now) })
    return { id: mistakeId, merged: false }
  }

  /* --------------------------------- 查询 --------------------------------- */

  private getBatchRow(id: string): BatchRow | undefined {
    return this.deps.db.get<BatchRow>('SELECT * FROM homework_batch WHERE id = ?', id)
  }

  listBatches(limit = 50): HomeworkBatchSummaryDTO[] {
    const n = Math.max(1, Math.min(100, limit))
    const rows = this.deps.db.all<BatchRow & { photo_count: number; question_count: number; pending_count: number; mistake_count: number }>(
      `SELECT b.*,
              (SELECT COUNT(*) FROM homework_photo p WHERE p.batch_id = b.id AND p.deleted_at IS NULL) AS photo_count,
              (SELECT COUNT(*) FROM extracted_homework_question q WHERE q.batch_id = b.id) AS question_count,
              (SELECT COUNT(*) FROM extracted_homework_question q WHERE q.batch_id = b.id AND q.review_status = 'pending_parent') AS pending_count,
              (SELECT COUNT(DISTINCT q.mistake_id) FROM extracted_homework_question q WHERE q.batch_id = b.id AND q.mistake_id IS NOT NULL AND q.review_status != 'rejected') AS mistake_count
       FROM homework_batch b ORDER BY b.created_at DESC LIMIT ${n}`
    )
    return rows.map((r) => this.summaryFromRow(r))
  }

  private summaryFromRow(r: BatchRow & { photo_count: number; question_count: number; pending_count: number; mistake_count: number }): HomeworkBatchSummaryDTO {
    return {
      id: r.id,
      title: r.title,
      subject: r.subject,
      grade: r.grade,
      homeworkDate: r.homework_date,
      status: r.status as HomeworkBatchStatus,
      note: r.note,
      photoCount: Number(r.photo_count ?? 0),
      questionCount: Number(r.question_count ?? 0),
      pendingCount: Number(r.pending_count ?? 0),
      autoMistakeCount: Number(r.mistake_count ?? 0),
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  }

  getSummary(id: string): HomeworkBatchSummaryDTO {
    const row = this.getBatchRow(id)
    if (!row) throw new AppError('NOT_FOUND', '作业批次不存在或已删除')
    const counts = this.deps.db.get<{ photo_count: number; question_count: number; pending_count: number; mistake_count: number }>(
      `SELECT
         (SELECT COUNT(*) FROM homework_photo p WHERE p.batch_id = ? AND p.deleted_at IS NULL) AS photo_count,
         (SELECT COUNT(*) FROM extracted_homework_question q WHERE q.batch_id = ?) AS question_count,
         (SELECT COUNT(*) FROM extracted_homework_question q WHERE q.batch_id = ? AND q.review_status = 'pending_parent') AS pending_count,
         (SELECT COUNT(DISTINCT q.mistake_id) FROM extracted_homework_question q WHERE q.batch_id = ? AND q.mistake_id IS NOT NULL AND q.review_status != 'rejected') AS mistake_count`,
      id,
      id,
      id,
      id
    )!
    return this.summaryFromRow({ ...row, ...counts })
  }

  getBatch(id: string): HomeworkBatchDetailDTO {
    const summary = this.getSummary(id)
    const pageRows = this.deps.db.all<PageRow>('SELECT * FROM homework_page WHERE batch_id = ? ORDER BY page_order ASC', id)
    const photoRows = this.deps.db.all<PhotoRow>('SELECT * FROM homework_photo WHERE batch_id = ?', id)
    const photoMap = new Map(photoRows.map((p) => [p.id, p]))
    const extracted = this.deps.db.all<ExtractedRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM extracted_homework_question q
       LEFT JOIN knowledge_point k ON k.id = q.kp_id
       WHERE q.batch_id = ? ORDER BY q.page_id ASC, q.order_index ASC`,
      id
    )
    const pages: HomeworkPageDTO[] = pageRows.map((p) => {
      const photo = photoMap.get(p.photo_id)
      const quality = safeJsonParse<HomeworkQualityDTO | null>(p.quality_json, null)
      return {
        id: p.id,
        photoId: p.photo_id,
        pageOrder: p.page_order,
        filePath: photo?.file_path ?? '',
        fileName: photo?.file_path ? basename(photo.file_path) : '',
        quality,
        passed: !!p.passed,
        ocrText: p.ocr_text,
        ocrConfidence: p.ocr_confidence,
        recognitionStatus: (p.recognition_status as HomeworkPageDTO['recognitionStatus']) ?? 'pending',
        ocrError: p.ocr_error ?? null,
        questions: extracted.filter((q) => q.page_id === p.id).map((q) => this.questionRowToDTO(q))
      }
    })
    const gradingRow = this.deps.db.get<GradingRow>(
      'SELECT * FROM homework_grading_result WHERE batch_id = ? ORDER BY created_at DESC LIMIT 1',
      id
    )
    let grading: HomeworkBatchDetailDTO['grading'] = null
    if (gradingRow) {
      const parsed = safeJsonParse<{ summary?: Record<string, unknown>; warnings?: string[] }>(gradingRow.summary_json, {})
      grading = {
        engine: gradingRow.engine,
        modelUsed: gradingRow.model_used,
        warnings: parsed.warnings ?? [],
        summary: parsed.summary ?? null
      }
    }
    return { ...summary, pages, grading }
  }

  private questionRowToDTO(row: ExtractedRowWithKp): HomeworkQuestionDTO {
    return {
      id: row.id,
      pageId: row.page_id,
      batchId: row.batch_id,
      orderIndex: row.order_index,
      questionText: row.question_text,
      studentAnswer: row.student_answer,
      correctAnswer: row.correct_answer,
      isCorrect: row.is_correct === null ? null : !!row.is_correct,
      kpId: row.kp_id,
      kpName: row.kp_name ?? null,
      chapterId: row.chapter_id,
      textbookId: row.textbook_id,
      causeCode: (row.cause_code as CauseCode | null) ?? null,
      difficulty: (row.difficulty as Difficulty | null) ?? null,
      confidence: row.confidence,
      textbookRef: safeJsonParse<KpRef | null>(row.textbook_ref_json, null),
      suggestion: row.suggestion,
      gradingBasis: row.grading_basis,
      reviewStatus: row.review_status as HomeworkQuestionDTO['reviewStatus'],
      mistakeId: row.mistake_id,
      reviewedAt: row.reviewed_at,
      createdAt: row.created_at
    }
  }

  /* --------------------------------- 管理员审核 --------------------------------- */

  reviewQuestion(input: HomeworkReviewInput): HomeworkQuestionDTO {
    const row = this.deps.db.get<ExtractedRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM extracted_homework_question q
       LEFT JOIN knowledge_point k ON k.id = q.kp_id WHERE q.id = ?`,
      input.questionId
    )
    if (!row) throw new AppError('NOT_FOUND', '作业题目不存在或已删除')
    const now = nowIso()

    if (input.action === 'reject') {
      this.deps.db.tx(() => {
        if (row.mistake_id) {
          this.deps.mistakes.update(row.mistake_id, { review_status: 'ignored', updated_at: now })
        }
        this.deps.db.run(
          "UPDATE extracted_homework_question SET review_status = 'rejected', reviewed_at = ?, updated_at = ? WHERE id = ?",
          now,
          now,
          row.id
        )
        this.deps.audit?.insert({
          targetType: 'homework_question',
          targetId: row.id,
          action: 'homework_question_reject',
          before: { reviewStatus: row.review_status, mistakeId: row.mistake_id },
          after: { reviewStatus: 'rejected' },
          reason: input.reason
        })
      })
      return this.reloadQuestion(row.id)
    }

    // approve：管理员确认对错（必要时覆盖知识点、错因、答案）
    const isCorrect =
      input.isCorrect !== undefined ? input.isCorrect : row.is_correct === null ? undefined : !!row.is_correct
    if (isCorrect === undefined) {
      throw new AppError('BAD_REQUEST', '请先确认这道题学生是做对了还是做错了')
    }
    const kpId = input.kpId ?? row.kp_id
    if (!isCorrect && !kpId) {
      throw new AppError('BAD_REQUEST', '确认做错并收录错题前，请先选择所属知识点')
    }
    const kpMeta = kpId ? this.deps.knowledge.getKpMeta(kpId) : undefined
    if (!isCorrect && kpId && !kpMeta) throw new AppError('NOT_FOUND', '选择的知识点不存在或教材已删除')
    const causeCode = input.causeCode !== undefined ? input.causeCode : ((row.cause_code as CauseCode | null) ?? null)
    const studentAnswer = input.studentAnswer !== undefined ? input.studentAnswer.trim() || null : row.student_answer
    const correctAnswer = input.correctAnswer !== undefined ? input.correctAnswer.trim() || null : row.correct_answer
    const suggestion = input.suggestion !== undefined ? input.suggestion.trim() || null : row.suggestion

    this.deps.db.tx(() => {
      let mistakeId: string | null = row.mistake_id
      if (isCorrect) {
        if (row.mistake_id) {
          // 管理员改判为答对：忽略之前自动生成的错题
          this.deps.mistakes.update(row.mistake_id, { review_status: 'ignored', updated_at: now })
          mistakeId = null
        }
      } else if (row.mistake_id) {
        // 已有错题（自动生成）：管理员确认后标记为管理员已确认，不重复计数
        this.deps.mistakes.update(row.mistake_id, {
          review_status: 'approved',
          mastery_status: 'unmastered',
          cause_code: causeCode,
          student_answer: studentAnswer,
          correct_answer: correctAnswer,
          updated_at: now
        })
      } else {
        const merged = this.upsertHomeworkMistake({
          id: row.id,
          kpId: kpId!,
          chapterId: kpMeta?.chapter_id ?? null,
          textbookId: kpMeta?.textbook_id ?? null,
          questionText: row.question_text,
          studentAnswer,
          correctAnswer,
          causeCode,
          confidence: row.confidence,
          suggestion,
          reviewStatus: 'approved',
          now
        })
        mistakeId = merged.id
      }
      this.deps.db.run(
        `UPDATE extracted_homework_question SET is_correct = ?, kp_id = ?, chapter_id = ?, textbook_id = ?,
           cause_code = ?, student_answer = ?, correct_answer = ?, suggestion = ?, review_status = 'approved',
           mistake_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`,
        isCorrect ? 1 : 0,
        kpId,
        kpMeta?.chapter_id ?? row.chapter_id,
        kpMeta?.textbook_id ?? row.textbook_id,
        isCorrect ? null : causeCode,
        studentAnswer,
        correctAnswer,
        suggestion,
        mistakeId,
        now,
        now,
        row.id
      )
      this.deps.audit?.insert({
        targetType: 'homework_question',
        targetId: row.id,
        action: 'homework_question_approve',
        before: { reviewStatus: row.review_status, isCorrect: row.is_correct, kpId: row.kp_id },
        after: { reviewStatus: 'approved', isCorrect, kpId, causeCode, mistakeId },
        reason: input.reason
      })
    })
    return this.reloadQuestion(row.id)
  }

  private reloadQuestion(id: string): HomeworkQuestionDTO {
    const row = this.deps.db.get<ExtractedRowWithKp>(
      `SELECT q.*, k.name AS kp_name FROM extracted_homework_question q
       LEFT JOIN knowledge_point k ON k.id = q.kp_id WHERE q.id = ?`,
      id
    )!
    return this.questionRowToDTO(row)
  }

  /* --------------------------------- 重新分析 / 删除 / 导出 --------------------------------- */

  reprocess(batchId: string): HomeworkBatchSummaryDTO {
    const batch = this.getBatchRow(batchId)
    if (!batch) throw new AppError('NOT_FOUND', '作业批次不存在或已删除')
    const now = nowIso()
    this.deps.db.tx(() => {
      this.deps.db.run('DELETE FROM extracted_homework_question WHERE batch_id = ?', batchId)
      this.deps.db.run('DELETE FROM homework_grading_result WHERE batch_id = ?', batchId)
      this.deps.db.run(
        "UPDATE homework_page SET quality_json = NULL, passed = 0, ocr_text = NULL, ocr_confidence = NULL, recognition_status = 'pending', ocr_error = NULL, updated_at = ? WHERE batch_id = ?",
        now,
        batchId
      )
      this.deps.db.run("UPDATE homework_batch SET status = 'processing', updated_at = ? WHERE id = ?", now, batchId)
      this.deps.audit?.insert({
        targetType: 'homework_batch',
        targetId: batchId,
        action: 'homework_reprocess',
        before: { status: batch.status },
        after: { status: 'processing' },
        reason: '管理员重新分析'
      })
    })
    this.deps.queue.enqueue({
      type: HOMEWORK_JOB,
      payload: { batchId },
      idempotencyKey: `homework:${batchId}:r${Date.now()}`,
      maxAttempts: 2
    })
    return this.getSummary(batchId)
  }

  deleteBatch(batchId: string): { ok: true } {
    const batch = this.getBatchRow(batchId)
    if (!batch) throw new AppError('NOT_FOUND', '作业批次不存在或已删除')
    const photos = this.deps.db.all<PhotoRow>('SELECT * FROM homework_photo WHERE batch_id = ?', batchId)
    const mistakeIds = this.deps.db
      .all<{ mistake_id: string }>(
        "SELECT DISTINCT mistake_id FROM extracted_homework_question WHERE batch_id = ? AND mistake_id IS NOT NULL",
        batchId
      )
      .map((r) => r.mistake_id)
    this.deps.db.tx(() => {
      // 仅忽略由本批次作业自动生成/确认、且没有其他证据来源的错题，避免误删练习错题
      for (const mid of mistakeIds) {
        const otherEvidence = this.deps.db.get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM mistake_evidence WHERE mistake_id = ? AND source != 'homework'",
          mid
        )
        if (Number(otherEvidence?.c ?? 0) === 0) {
          this.deps.mistakes.update(mid, { review_status: 'ignored', updated_at: nowIso() })
        }
      }
      this.deps.db.run('DELETE FROM mistake_evidence WHERE extracted_question_id IN (SELECT id FROM extracted_homework_question WHERE batch_id = ?)', batchId)
      this.deps.db.run('DELETE FROM extracted_homework_question WHERE batch_id = ?', batchId)
      this.deps.db.run('DELETE FROM homework_grading_result WHERE batch_id = ?', batchId)
      this.deps.db.run('DELETE FROM homework_page WHERE batch_id = ?', batchId)
      this.deps.db.run('DELETE FROM homework_photo WHERE batch_id = ?', batchId)
      this.deps.db.run('DELETE FROM homework_batch WHERE id = ?', batchId)
      this.deps.audit?.insert({
        targetType: 'homework_batch',
        targetId: batchId,
        action: 'homework_delete',
        before: { title: batch.title, photos: photos.length },
        after: null,
        reason: '管理员删除作业照片及分析数据'
      })
    })
    try {
      rmSync(join(this.deps.homeworkDir, batchId), { recursive: true, force: true })
    } catch (err) {
      this.deps.logger?.warn('homework', 'remove homework files failed', err)
    }
    return { ok: true }
  }

  exportBatchJson(batchId: string): string {
    const detail = this.getBatch(batchId)
    const payload = {
      exportedAt: nowIso(),
      batch: {
        id: detail.id,
        title: detail.title,
        subject: detail.subject,
        grade: detail.grade,
        homeworkDate: detail.homeworkDate,
        status: detail.status,
        createdAt: detail.createdAt
      },
      grading: detail.grading,
      pages: detail.pages.map((p) => ({
        pageOrder: p.pageOrder,
        recognitionStatus: p.recognitionStatus,
        ocrConfidence: p.ocrConfidence,
        quality: p.quality,
        ocrText: p.ocrText,
        questions: p.questions
      }))
    }
    return JSON.stringify(payload, null, 2)
  }
}

/** 作业错因中文名（供界面/导出复用） */
export const HOMEWORK_CAUSE_LABEL = CAUSE_LABEL