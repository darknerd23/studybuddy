import type { CauseCode, MasteryLevel, MistakeSource, Subject } from '@shared/enums'
import { CAUSE_LABEL, normalizeStage } from '@shared/enums'
import type {
  AnswerInput,
  AnswerResultDTO,
  MistakeDetailDTO,
  MistakeDTO,
  MistakeGroupDTO,
  MistakeListInput,
  MistakeUpdateInput,
  PracticeHomeDTO,
  PracticeScopeDTO,
  PracticeSessionDTO,
  PracticeStartInput,
  QuestionDTO,
  SessionDTO,
  SessionSummaryDTO
} from '@shared/types'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { AuditRepo } from '../repositories/auditRepo'
import type {
  AnswerRow,
  KnowledgeRepo,
  MistakeRepo,
  MistakeRow,
  PracticeRepo,
  QuestionRepo,
  SessionRow
} from '../repositories/learningRepo'
import {
  masteryLevel,
  mistakeRowToDTO,
  questionRowToDTO,
  sessionRowToDTO
} from '../repositories/learningRepo'
import type { TextbookRepo } from '../repositories/textbookRepo'
import type { ModelService } from '../ai/modelService'
import { AppError } from '../util/errors'
import { nowIso, safeJsonParse, uid } from '../util/helpers'
import {
  applyMasteryUpdate,
  causeName,
  causeRationale,
  encouragementFor,
  gradeAnswer,
  inferCause,
  mistakeDedupeKey,
  mistakeStemHash,
  type MasteryState
} from './grading'
import type { QuestionService } from './questionService'
import type { ReviewService } from './reviewService'

export interface PracticeServiceDeps {
  db: Db
  knowledge: KnowledgeRepo
  questions: QuestionRepo
  practice: PracticeRepo
  mistakes: MistakeRepo
  textbooks: TextbookRepo
  questionService: QuestionService
  review: ReviewService
  models: ModelService
  audit?: AuditRepo
  logger?: Logger
}

interface ResumeState {
  questionIds?: string[]
  taskId?: string | null
}

function resumeQuestionIds(row: SessionRow): string[] {
  return safeJsonParse<ResumeState>(row.resume_state_json, {}).questionIds ?? []
}

function clampInt(value: number | undefined, min: number, max: number, fallback = 0): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

/** 练习与答题服务：开练（自适应组题）、判分、错因、掌握度更新、错题入库去重合并、断点续练 */
export class PracticeService {
  constructor(private readonly deps: PracticeServiceDeps) {}

  /* --------------------------------- 首页信息 --------------------------------- */

  home(): PracticeHomeDTO {
    const parsedTextbooks = this.deps.textbooks.list().filter((t) => t.parse_status === 'done').length
    const counts = this.deps.knowledge.counts()
    const mistakeCounts = this.deps.mistakes.countActive()
    const activeRow = this.deps.practice.latestActiveSession()
    const focusKpIds = this.focusKpIds()
    return {
      parsedTextbooks,
      kpCount: counts.totalKps,
      practicedKps: counts.practiced,
      masteredKps: counts.mastered,
      weakKps: counts.weak,
      mistakeCount: mistakeCounts.total,
      pendingMistakes: mistakeCounts.unmastered,
      dueReviewCount: this.deps.review.dueCount(),
      focusKpIds,
      focusKpCount: focusKpIds.length,
      activeSession: activeRow ? sessionRowToDTO(activeRow) : null,
      canStart: counts.totalKps > 0,
      message:
        counts.totalKps === 0
          ? parsedTextbooks === 0
            ? '还没有可用的教材，请管理员先上传课本并等解析完成哦'
            : '课本里还没有提取到知识点，请管理员到教材库重新解析一下'
          : null,
      aiAvailable: this.deps.models.isAvailable()
    }
  }

  /**
   * 今日「只练还不熟」推荐：待加强 / 学习中优先，其次是练得少还没掌握的，最多 16 个。
   * 已掌握的跳过；练习过的按掌握度升序，没练过的按书本顺序补在后面。
   */
  private focusKpIds(limit = 16): string[] {
    const rows = this.deps.knowledge.listGraphRows()
    const rank = (r: (typeof rows)[number]): number => {
      const practiceCount = Number(r.practice_count ?? 0)
      const mastery = Number(r.mastery ?? 0.3)
      const level = masteryLevel({ practiceCount, mastery })
      if (level === 'weak') return 0
      if (level === 'learning') return 1
      return practiceCount === 0 ? 2 : 3
    }
    return rows
      .filter((r) => {
        const practiceCount = Number(r.practice_count ?? 0)
        const mastery = Number(r.mastery ?? 0.3)
        return masteryLevel({ practiceCount, mastery }) !== 'mastered'
      })
      .map((r, i) => ({ r, i, k: rank(r) }))
      .sort((a, b) => a.k - b.k || a.i - b.i)
      .slice(0, limit)
      .map((x) => x.r.kp_id)
  }

  /* --------------------------------- 开始练习 --------------------------------- */

  /** 学习端「选学段 / 年级 / 科目 / 知识点」用的范围数据：只读，不含教材原文，学生可自行选择 */
  scopeOptions(): PracticeScopeDTO {
    const rows = this.deps.knowledge.listGraphRows()
    const stages = [...new Set(rows.map((r) => normalizeStage(r.stage)))]
    const grades = [...new Set(rows.map((r) => Number(r.grade)))].sort((a, b) => a - b)
    const subjects = [...new Set(rows.map((r) => r.subject as Subject))]
    const kps = rows.map((r) => {
      const practiceCount = Number(r.practice_count ?? 0)
      const mastery = Number(r.mastery ?? 0.3)
      return {
        id: r.kp_id,
        name: r.name,
        stage: normalizeStage(r.stage),
        grade: Number(r.grade),
        subject: r.subject as Subject,
        textbookId: r.textbook_id,
        textbookTitle: r.textbook_title,
        chapterId: r.chapter_id,
        chapterTitle: r.chapter_title,
        mastery,
        practiceCount,
        level: masteryLevel({ practiceCount, mastery }),
        questionCount: Number(r.question_count ?? 0)
      }
    })
    return { stages, grades, subjects, kps }
  }

  async startSession(input: PracticeStartInput = {}): Promise<PracticeSessionDTO> {
    const requestedMode = input.mode ?? 'practice'
    let mode: SessionDTO['mode'] = requestedMode
    let questionIds: string[] = []
    let batchId: string | null = null
    let reviewTaskId: string | null = null

    if (input.batchId) {
      const batch = this.deps.questions.getBatch(input.batchId)
      if (!batch) throw new AppError('NOT_FOUND', '题目批次不存在')
      const rows = this.deps.questions.listByBatch(batch.id).filter((q) => q.status !== 'disabled')
      if (rows.length === 0) throw new AppError('NOT_FOUND', '这批题目已被停用，请重新开始练习')
      questionIds = rows.map((r) => r.id)
      batchId = batch.id
      if (!input.mode && (batch.mode === 'practice' || batch.mode === 'review' || batch.mode === 'mistake')) {
        mode = batch.mode
      }
    } else if (requestedMode === 'review') {
      // 周期复习：今日到期错题 → 优先同知识点变式题，其次原题
      const task = this.deps.review.ensureDailyTask()
      if (!task) throw new AppError('NO_CONTENT', '今天没有到期的复习任务，真棒！')
      const limit = Math.max(1, Math.min(20, input.count ?? 6))
      const taskMistakeIds = new Set(task.mistakeIds)
      const due = this.deps.review
        .dueEntries()
        .filter((e) => taskMistakeIds.has(e.mistake.id))
        .slice(0, limit)
      if (due.length === 0) throw new AppError('NO_CONTENT', '今天没有到期的复习任务，真棒！')
      const variantItems = due.map((e) => ({ kpId: e.mistake.kp_id, questionId: e.mistake.question_id }))
      let variants: QuestionDTO[] = []
      try {
        variants = await this.deps.questionService.generateVariants(variantItems, Math.min(8, due.length + 2))
      } catch (err) {
        this.deps.logger?.warn('practice', 'generate review variants failed, fallback to original questions', err)
      }
      const variantPool = new Map<string, QuestionDTO[]>()
      for (const v of variants) {
        if (!v.kpId) continue
        const arr = variantPool.get(v.kpId) ?? []
        arr.push(v)
        variantPool.set(v.kpId, arr)
      }
      const picked: QuestionDTO[] = []
      const usedIds = new Set<string>()
      const takeVariant = (kpId: string): QuestionDTO | null => {
        const pool = variantPool.get(kpId)
        while (pool && pool.length > 0) {
          const q = pool.shift()!
          if (!usedIds.has(q.id)) return q
        }
        return null
      }
      for (const entry of due) {
        const variant = takeVariant(entry.mistake.kp_id)
        if (variant) {
          usedIds.add(variant.id)
          picked.push(variant)
          continue
        }
        if (entry.mistake.question_id) {
          const original = this.deps.questions.getQuestion(entry.mistake.question_id)
          if (original && original.status !== 'disabled' && !usedIds.has(original.id)) {
            usedIds.add(original.id)
            picked.push(questionRowToDTO(original))
          }
        }
      }
      if (picked.length === 0) throw new AppError('GENERATE_EMPTY', '今天的复习题暂时准备不出来，请稍后再试')
      questionIds = picked.map((q) => q.id)
      mode = 'review'
      reviewTaskId = task.id
    } else if (requestedMode === 'mistake') {
      const picked = this.pickMistakesForReview(input)
      const linked: QuestionDTO[] = []
      const needKpIds: string[] = []
      let needCount = 0
      for (const m of picked) {
        if (m.question_id) {
          const q = this.deps.questions.getQuestion(m.question_id)
          if (q && q.status !== 'disabled' && !linked.some((x) => x.id === q.id)) {
            linked.push(questionRowToDTO(q))
            continue
          }
        }
        if (!needKpIds.includes(m.kp_id)) needKpIds.push(m.kp_id)
        needCount += 1
      }
      if (needCount > 0 && needKpIds.length > 0) {
        try {
          const batch = await this.deps.questionService.generate({
            mode: 'mistake',
            kpIds: needKpIds,
            count: Math.min(20, needCount)
          })
          linked.push(...batch.questions)
        } catch (err) {
          // 错题组卷兜底：即使新题生成失败，也尽量用已有原题复习
          if (linked.length === 0) throw err
          this.deps.logger?.warn('practice', 'generate mistake review questions failed', err)
        }
      }
      if (linked.length === 0) throw new AppError('NO_CONTENT', '太棒了，现在没有需要复习的错题')
      questionIds = linked.map((q) => q.id)
      mode = 'mistake'
    } else {
      const target = Math.max(1, Math.min(20, input.count ?? 6))
      const batch = await this.deps.questionService.generate({
        mode: requestedMode,
        kpIds: input.kpIds,
        textbookId: input.textbookId,
        count: target
      })
      let picked = batch.questions
      if (picked.length < target) {
        // 新题因去重不足时，从已有题库补充同知识点的题目（间隔检索同样有助于巩固）
        const kpsOfBatch = batch.kpIds.length > 0 ? batch.kpIds : (input.kpIds ?? [])
        const used = new Set(picked.map((q) => q.id))
        const existing = this.deps.questions
          .list({ limit: 200 })
          .filter(
            (q) =>
              q.status === 'approved' &&
              !!q.kp_id &&
              kpsOfBatch.includes(q.kp_id) &&
              !used.has(q.id)
          )
          .map(questionRowToDTO)
        picked = [...picked, ...existing].slice(0, target)
      }
      questionIds = picked.map((q) => q.id)
      batchId = batch.batchId
      mode = requestedMode
    }

    const rows = this.deps.questions.listByIds(questionIds)
    const orderedIds = rows.map((r) => r.id)
    if (orderedIds.length === 0) throw new AppError('GENERATE_EMPTY', '暂时没有可以练习的题目')

    const firstKpId = rows.find((r) => r.kp_id)?.kp_id ?? null
    const meta = firstKpId ? this.deps.knowledge.getKpMeta(firstKpId) : undefined
    const now = nowIso()
    const sessionId = uid()
    const kpIds = [...new Set(rows.map((r) => r.kp_id).filter((x): x is string => !!x))]

    this.deps.db.tx(() => {
      // 新开练习时把之前未完成的会话标记为已放弃，避免多个进行中会话
      const active = this.deps.practice.latestActiveSession()
      if (active) {
        this.deps.practice.updateSession(active.id, { status: 'abandoned', ended_at: now, updated_at: now })
      }
      this.deps.practice.insertSession({
        id: sessionId,
        mode,
        batch_id: batchId,
        grade: meta?.grade ?? null,
        subject: meta?.subject ?? null,
        chapter_id: meta?.chapter_id ?? null,
        kp_ids_json: JSON.stringify(kpIds),
        status: 'in_progress',
        current_index: 0,
        total_count: orderedIds.length,
        correct_count: 0,
        hint_total: 0,
        elapsed_sec: 0,
        resume_state_json: JSON.stringify({ questionIds: orderedIds, ...(reviewTaskId ? { taskId: reviewTaskId } : {}) }),
        started_at: now,
        ended_at: null,
        updated_at: now
      })
    })
    return this.getSession(sessionId)
  }

  private pickMistakesForReview(input: PracticeStartInput): MistakeRow[] {
    const limit = Math.max(1, Math.min(20, input.count ?? 5))
    if (input.mistakeIds && input.mistakeIds.length > 0) {
      const rows = this.deps.mistakes.listByIds(input.mistakeIds).filter((m) => m.review_status !== 'ignored')
      if (rows.length === 0) throw new AppError('NO_CONTENT', '选中的错题不存在或已被忽略')
      return rows.slice(0, 20)
    }
    let rows = this.deps.mistakes.list({ limit: 200 })
    // 按知识点复习：只取这一批知识点下的错题，一次把同一类问题清干净
    const kpIds = input.mistakeKpIds ?? []
    if (kpIds.length > 0) {
      const wanted = new Set(kpIds)
      rows = rows.filter((m) => !!m.kp_id && wanted.has(m.kp_id))
      if (rows.length === 0) throw new AppError('NO_CONTENT', '这个知识点下已经没有需要复习的错题了')
    }
    if (rows.length === 0) throw new AppError('NO_CONTENT', '太棒了，现在没有需要复习的错题')
    // 优先未掌握、出现次数多的错题
    return [...rows]
      .sort((a, b) => {
        const ma = a.mastery_status === 'unmastered' ? 0 : a.mastery_status === 'needs_review' ? 1 : 2
        const mb = b.mastery_status === 'unmastered' ? 0 : b.mastery_status === 'needs_review' ? 1 : 2
        if (ma !== mb) return ma - mb
        return b.occurrence_count - a.occurrence_count
      })
      .slice(0, limit)
  }

  /* ------------------------------ 错题按知识点聚类 ------------------------------ */

  /**
   * 把错题按知识点聚成一组一组：同一知识点的错题放在一起，能看出「哪一类题老出错」，
   * 而不是在一堆散题里逐个点。已掌握/巩固中/待复习的比例也一起给出。
   */
  mistakeGroups(input: MistakeListInput = {}): MistakeGroupDTO[] {
    const rows = this.deps.mistakes.list({ ...input, limit: 200 })
    const map = new Map<string, MistakeGroupDTO & { causeCount: Map<CauseCode, number> }>()
    for (const row of rows) {
      const key = row.kp_id ?? '__none__'
      let group = map.get(key)
      if (!group) {
        group = {
          kpId: row.kp_id ?? null,
          kpName: row.kp_name ?? '未关联知识点',
          textbookId: row.textbook_id ?? null,
          textbookTitle: row.textbook_title ?? null,
          chapterTitle: row.chapter_title ?? null,
          total: 0,
          unmastered: 0,
          needsReview: 0,
          mastered: 0,
          occurrenceTotal: 0,
          topCauses: [],
          lastSeenAt: row.last_seen_at,
          sampleStem: row.stem,
          mistakeIds: [],
          causeCount: new Map<CauseCode, number>()
        }
        map.set(key, group)
      }
      group.total += 1
      group.occurrenceTotal += row.occurrence_count ?? 1
      if (row.mastery_status === 'unmastered') group.unmastered += 1
      else if (row.mastery_status === 'needs_review') group.needsReview += 1
      else group.mastered += 1
      if (row.last_seen_at > group.lastSeenAt) {
        group.lastSeenAt = row.last_seen_at
        group.sampleStem = row.stem
      }
      group.mistakeIds.push(row.id)
      // 一道题只计一次错因：优先用历史错因列表，没有再看当前错因
      const codes = row.cause_codes_json ? safeJsonParse<CauseCode[]>(row.cause_codes_json, []) ?? [] : []
      const rowCodes = codes.length > 0 ? codes : row.cause_code ? [row.cause_code as CauseCode] : []
      for (const code of new Set(rowCodes)) {
        group.causeCount.set(code, (group.causeCount.get(code) ?? 0) + 1)
      }
    }

    return [...map.values()]
      .map((g) => ({
        kpId: g.kpId,
        kpName: g.kpName,
        textbookId: g.textbookId,
        textbookTitle: g.textbookTitle,
        chapterTitle: g.chapterTitle,
        total: g.total,
        unmastered: g.unmastered,
        needsReview: g.needsReview,
        mastered: g.mastered,
        occurrenceTotal: g.occurrenceTotal,
        topCauses: [...g.causeCount.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([code, count]) => ({ code, count })),
        lastSeenAt: g.lastSeenAt,
        sampleStem: g.sampleStem,
        mistakeIds: g.mistakeIds
      }))
      .sort((a, b) => {
        if (a.unmastered !== b.unmastered) return b.unmastered - a.unmastered
        if (a.occurrenceTotal !== b.occurrenceTotal) return b.occurrenceTotal - a.occurrenceTotal
        return b.lastSeenAt.localeCompare(a.lastSeenAt)
      })
  }

  /* --------------------------------- 会话读取 --------------------------------- */

  getSession(sessionId: string): PracticeSessionDTO {
    let row = this.deps.practice.getSession(sessionId)
    if (!row) throw new AppError('NOT_FOUND', '练习不存在或已删除')
    let ids = resumeQuestionIds(row)
    const loaded = this.deps.questions.listByIds(ids)
    // 管理员在审核页停用题目后，学生端（含断点续练）不应再看到这些题
    const usable = loaded.filter((q) => q.status !== 'disabled')
    if (usable.length !== loaded.length) {
      ids = usable.map((q) => q.id)
      const now = nowIso()
      if (ids.length === 0) {
        this.deps.practice.updateSession(row.id, { status: 'abandoned', ended_at: now, updated_at: now })
        throw new AppError('NOT_FOUND', '这批题目已被管理员停用，请重新开始练习')
      }
      const state = safeJsonParse<ResumeState>(row.resume_state_json, {})
      this.deps.practice.updateSession(row.id, {
        total_count: ids.length,
        current_index: Math.min(row.current_index, Math.max(0, ids.length - 1)),
        resume_state_json: JSON.stringify({ ...state, questionIds: ids }),
        updated_at: now
      })
      row = this.deps.practice.getSession(sessionId) ?? row
    }
    const questions = usable.map(questionRowToDTO)
    const answers = this.deps.practice.listAnswers(sessionId).map((a) => ({
      questionId: a.question_id,
      answerText: a.answer_text ?? '',
      isCorrect: !!a.is_correct,
      score: a.score,
      causeCode: a.cause_code
    }))
    return { session: sessionRowToDTO(row), questions, answers }
  }

  getActive(): PracticeSessionDTO | null {
    const row = this.deps.practice.latestActiveSession()
    if (!row) return null
    try {
      return this.getSession(row.id)
    } catch {
      return null
    }
  }

  history(limit = 20): SessionDTO[] {
    return this.deps.practice.listSessions(limit).map(sessionRowToDTO)
  }

  /* --------------------------------- 提交答案 --------------------------------- */

  answer(input: AnswerInput): AnswerResultDTO {
    const session = this.deps.practice.getSession(input.sessionId)
    if (!session) throw new AppError('NOT_FOUND', '练习不存在，请重新开始')
    const qRow = this.deps.questions.getQuestion(input.questionId)
    if (!qRow) throw new AppError('NOT_FOUND', '题目不存在')
    const question = questionRowToDTO(qRow)
    const questionIds = resumeQuestionIds(session)
    if (questionIds.length > 0 && !questionIds.includes(question.id)) {
      throw new AppError('BAD_REQUEST', '这道题不属于当前练习')
    }

    // 幂等：同一题重复提交（如双击、断网重试）不重复计分、不重复累加错题
    const existing = this.deps.practice.findAnswer(session.id, question.id)
    if (existing) return this.buildResultFromExisting(session, question, existing)

    if (session.status !== 'in_progress') {
      throw new AppError('CONFLICT', '本次练习已经结束，请开始新的练习')
    }

    const timeSec = clampInt(input.timeSpentSec, 0, 7200, 0)
    const hintCount = clampInt(input.hintCount, 0, 5, 0)
    const hintsViewed = (input.hintsViewed ?? []).slice(0, 5)
    const gradable = { type: question.type, answer: question.answer, options: question.options }
    const grade = gradeAnswer(gradable, input.answerText)
    const isCorrect = grade.isCorrect
    const inferred =
      isCorrect
        ? null
        : input.causeCode
          ? { code: input.causeCode, rationale: causeRationale(input.causeCode) }
          : question.variantOfQuestionId && hintCount === 0
            ? { code: 'transfer_fail' as CauseCode, rationale: causeRationale('transfer_fail') }
            : inferCause({ question: gradable, actualAnswer: input.answerText, grade, hintCount })
    const causeCode: CauseCode | null = isCorrect ? null : (inferred?.code ?? null)
    const now = nowIso()

    let masteryResult = { mastery: 0.3, delta: 0, level: 'not_started' as MasteryLevel }
    let mistakeResult: AnswerResultDTO['mistake'] = null
    const answerId = uid()
    const idx = questionIds.indexOf(question.id)
    const isLast = idx >= 0 ? idx === questionIds.length - 1 : session.current_index + 1 >= session.total_count

    this.deps.db.tx(() => {
      this.deps.practice.insertAnswer({
        id: answerId,
        session_id: session.id,
        question_id: question.id,
        kp_id: question.kpId,
        answer_text: input.answerText,
        is_correct: isCorrect ? 1 : 0,
        score: grade.score,
        time_spent_sec: timeSec,
        hint_count: hintCount,
        hints_viewed_json: hintsViewed.length > 0 ? JSON.stringify(hintsViewed) : null,
        cause_code: causeCode,
        self_reflection: null,
        ai_feedback: null,
        graded_by: grade.gradedBy,
        grading_confidence: grade.confidence,
        created_at: now
      })

      const nextIndex = idx >= 0 ? Math.max(session.current_index, idx + 1) : session.current_index + 1
      const completed = nextIndex >= session.total_count
      this.deps.practice.updateSession(session.id, {
        status: completed ? 'completed' : 'in_progress',
        current_index: nextIndex,
        correct_count: session.correct_count + (isCorrect ? 1 : 0),
        hint_total: session.hint_total + hintCount,
        elapsed_sec: session.elapsed_sec + timeSec,
        ended_at: completed ? now : session.ended_at,
        updated_at: now
      })

      if (question.kpId) {
        const kpId = question.kpId
        const prevRow = this.deps.knowledge.getState(kpId)
        const prevState: MasteryState | null = prevRow
          ? {
              mastery: prevRow.mastery,
              accuracy: prevRow.accuracy,
              practiceCount: prevRow.practice_count,
              correctCount: prevRow.correct_count,
              hintCount: prevRow.hint_count,
              avgTimeSec: prevRow.avg_time_sec,
              lastPracticedAt: prevRow.last_practiced_at,
              errorDistribution: safeJsonParse<Record<string, number>>(prevRow.error_distribution_json, {})
            }
          : null
        const upd = applyMasteryUpdate(prevState, {
          score: grade.score,
          isCorrect,
          hintCount,
          timeSec,
          causeCode,
          now
        })
        this.deps.knowledge.upsertState(kpId, {
          mastery: upd.next.mastery,
          accuracy: upd.next.accuracy,
          practice_count: upd.next.practiceCount,
          correct_count: upd.next.correctCount,
          hint_count: upd.next.hintCount,
          avg_time_sec: upd.next.avgTimeSec,
          last_practiced_at: now,
          error_distribution_json: JSON.stringify(upd.next.errorDistribution),
          updated_at: now
        })
        this.deps.knowledge.addHistory(kpId, upd.next.mastery, isCorrect ? 'answer_correct' : 'answer_wrong', now, uid())
        masteryResult = { mastery: upd.next.mastery, delta: upd.delta, level: upd.level }

        const source: MistakeSource = session.mode === 'practice' ? 'practice' : 'review'
        const stemHash = mistakeStemHash(question.stem)
        const dedupeKey = mistakeDedupeKey(kpId, question.stem)
        const existingMistake = this.deps.mistakes.findByDedupeKey(dedupeKey)
        const isVariant = !!question.variantOfQuestionId
        const variantOriginalMistake =
          isVariant && question.variantOfQuestionId ? this.deps.mistakes.findByQuestionId(question.variantOfQuestionId) : undefined

        if (!isCorrect) {
          const confidence = grade.confidence
          if (existingMistake) {
            // 同一道题再次做错：合并到已有错题，不重复堆积
            const prevCodes = safeJsonParse<CauseCode[]>(existingMistake.cause_codes_json, [])
            const mergedCodes = [
              ...new Set<CauseCode>([
                ...(existingMistake.cause_code ? [existingMistake.cause_code as CauseCode] : []),
                ...prevCodes,
                ...(causeCode ? [causeCode] : [])
              ])
            ]
            this.deps.mistakes.updateByKey(dedupeKey, {
              occurrence_count: existingMistake.occurrence_count + 1,
              last_seen_at: now,
              student_answer: input.answerText,
              cause_code: causeCode,
              cause_codes_json: JSON.stringify(mergedCodes),
              confidence: Math.max(existingMistake.confidence ?? 0, confidence),
              mastery_status: 'unmastered',
              review_status:
                existingMistake.review_status === 'ignored'
                  ? 'ignored'
                  : confidence >= 0.75
                    ? 'auto_approved'
                    : existingMistake.review_status,
              updated_at: now
            })
            const after = this.deps.mistakes.findByDedupeKey(dedupeKey)!
            this.deps.mistakes.addEvidence(
              {
                id: uid(),
                mistake_id: after.id,
                source,
                student_answer_id: answerId,
                extracted_question_id: null,
                page_ref: null,
                student_answer: input.answerText,
                is_correct: 0,
                confidence,
                observed_at: now
              },
              now
            )
            mistakeResult = { id: after.id, merged: true, occurrenceCount: after.occurrence_count }
          } else {
            const id = uid()
            const reviewStatus = confidence >= 0.75 ? 'auto_approved' : 'pending_parent'
            const row: MistakeRow = {
              id,
              question_id: question.id,
              kp_id: kpId,
              chapter_id: question.chapterId,
              textbook_id: question.textbookId,
              source,
              stem: question.stem,
              options_json: question.options ? JSON.stringify(question.options) : null,
              correct_answer: question.answer,
              student_answer: input.answerText,
              analysis: question.explanation,
              cause_code: causeCode,
              cause_codes_json: JSON.stringify(causeCode ? [causeCode] : []),
              difficulty: question.difficulty,
              confidence,
              review_status: reviewStatus,
              mastery_status: 'unmastered',
              dedupe_key: dedupeKey,
              stem_hash: stemHash,
              similarity_cluster_id: variantOriginalMistake?.id ?? null,
              occurrence_count: 1,
              first_seen_at: now,
              last_seen_at: now,
              created_at: now,
              updated_at: now
            }
            this.deps.mistakes.insert(row)
            this.deps.mistakes.addEvidence(
              {
                id: uid(),
                mistake_id: id,
                source,
                student_answer_id: answerId,
                extracted_question_id: null,
                page_ref: null,
                student_answer: input.answerText,
                is_correct: 0,
                confidence,
                observed_at: now
              },
              now
            )
            mistakeResult = { id, merged: false, occurrenceCount: 1 }
          }
          // FSRS：本次错题记为 Again（当天进入复习）
          if (mistakeResult) {
            this.deps.review.recordAnswer({ mistakeId: mistakeResult.id, rating: 'again', at: new Date(now) })
          }
          // 变式题做错：原错题也记录一次“迁移失败”证据，并重新纳入复习计划
          if (isVariant && variantOriginalMistake && variantOriginalMistake.id !== mistakeResult?.id) {
            this.deps.mistakes.addEvidence(
              {
                id: uid(),
                mistake_id: variantOriginalMistake.id,
                source,
                student_answer_id: answerId,
                extracted_question_id: null,
                page_ref: null,
                student_answer: input.answerText,
                is_correct: 0,
                confidence: grade.confidence,
                observed_at: now
              },
              now
            )
            this.deps.mistakes.updateByKey(variantOriginalMistake.dedupe_key, {
              mastery_status: 'unmastered',
              updated_at: now
            })
            this.deps.review.recordAnswer({ mistakeId: variantOriginalMistake.id, rating: 'again', at: new Date(now) })
          }
        } else {
          // 答对了：命中已有错题（原题或变式题对应的原错题）时记录证据，连续两次答对视为已掌握，并推进 FSRS
          const targets: MistakeRow[] = []
          if (existingMistake) targets.push(existingMistake)
          if (isVariant && variantOriginalMistake && variantOriginalMistake.id !== existingMistake?.id) {
            targets.push(variantOriginalMistake)
          }
          const rating = hintCount > 0 ? 'hard' : 'good'
          for (const target of targets) {
            this.deps.mistakes.addEvidence(
              {
                id: uid(),
                mistake_id: target.id,
                source,
                student_answer_id: answerId,
                extracted_question_id: null,
                page_ref: null,
                student_answer: input.answerText,
                is_correct: 1,
                confidence: 1,
                observed_at: now
              },
              now
            )
            const recent = this.deps.mistakes.listEvidence(target.id, 3)
            const lastTwo = recent.slice(0, 2)
            const masteredNow = lastTwo.length >= 2 && lastTwo.every((e) => e.is_correct === 1)
            this.deps.mistakes.updateByKey(target.dedupe_key, {
              mastery_status: masteredNow ? 'mastered' : 'needs_review',
              updated_at: now
            })
            this.deps.review.recordAnswer({ mistakeId: target.id, rating, at: new Date(now) })
          }
        }
      }
    })

    const updatedSession = sessionRowToDTO(this.deps.practice.getSession(session.id)!)
    const cause = inferred
      ? {
          code: inferred.code,
          name: causeName(inferred.code),
          source: (input.causeCode ? 'self' : 'inferred') as 'self' | 'inferred',
          rationale: inferred.rationale
        }
      : null
    return {
      questionId: question.id,
      isCorrect,
      score: grade.score,
      correctAnswer: question.answer,
      explanation: question.explanation,
      steps: question.steps,
      cause,
      kp: {
        id: question.kpId,
        name: question.kpName ?? null,
        mastery: masteryResult.mastery,
        masteryDelta: masteryResult.delta,
        level: masteryResult.level
      },
      mistake: mistakeResult,
      session: updatedSession,
      encouragement: encouragementFor({ isCorrect, score: grade.score, level: masteryResult.level }),
      isLast
    }
  }

  private buildResultFromExisting(session: SessionRow, question: QuestionDTO, existing: AnswerRow): AnswerResultDTO {
    const isCorrect = !!existing.is_correct
    const state = question.kpId ? this.deps.knowledge.getState(question.kpId) : undefined
    const mastery = state?.mastery ?? 0.3
    const level: MasteryLevel = state
      ? masteryLevel({ practiceCount: state.practice_count, mastery: state.mastery })
      : 'not_started'
    const code = existing.cause_code as CauseCode | null
    const inferred =
      isCorrect || !code
        ? null
        : {
            code,
            name: CAUSE_LABEL[code] ?? code,
            source: 'inferred' as const,
            rationale: causeRationale(code)
          }
    const questionIds = resumeQuestionIds(session)
    const idx = questionIds.indexOf(question.id)
    const sessionDTO = sessionRowToDTO(session)
    return {
      questionId: question.id,
      isCorrect,
      score: existing.score,
      correctAnswer: question.answer,
      explanation: question.explanation,
      steps: question.steps,
      cause: inferred,
      kp: {
        id: question.kpId,
        name: question.kpName ?? null,
        mastery,
        masteryDelta: 0,
        level
      },
      mistake: null,
      session: sessionDTO,
      encouragement: encouragementFor({ isCorrect, score: existing.score, level }),
      isLast: idx >= 0 ? idx === questionIds.length - 1 : session.current_index + 1 >= session.total_count
    }
  }

  /** 学生看完结果后自主选择错因（元认知）：更新作答记录、错题与知识点错因分布 */
  setAnswerCause(input: { sessionId: string; questionId: string; causeCode: CauseCode }): AnswerResultDTO {
    const session = this.deps.practice.getSession(input.sessionId)
    if (!session) throw new AppError('NOT_FOUND', '练习不存在，请重新开始')
    const qRow = this.deps.questions.getQuestion(input.questionId)
    if (!qRow) throw new AppError('NOT_FOUND', '题目不存在')
    const question = questionRowToDTO(qRow)
    const existing = this.deps.practice.findAnswer(session.id, input.questionId)
    if (!existing) throw new AppError('BAD_REQUEST', '请先完成作答，再选择错因')
    if (existing.is_correct) throw new AppError('BAD_REQUEST', '答对的题目不需要选择错因哦')
    const now = nowIso()
    this.deps.db.tx(() => {
      this.deps.practice.updateAnswerCause(existing.id, input.causeCode)
      if (question.kpId) {
        const kpId = question.kpId
        const dedupeKey = mistakeDedupeKey(kpId, question.stem)
        const mistake = this.deps.mistakes.findByDedupeKey(dedupeKey)
        if (mistake) {
          const codes = [
            ...new Set<CauseCode>([
              ...(mistake.cause_code ? [mistake.cause_code as CauseCode] : []),
              ...safeJsonParse<CauseCode[]>(mistake.cause_codes_json, []),
              input.causeCode
            ])
          ]
          this.deps.mistakes.updateByKey(dedupeKey, {
            cause_code: input.causeCode,
            cause_codes_json: JSON.stringify(codes),
            updated_at: now
          })
        }
        const st = this.deps.knowledge.getState(kpId)
        if (st && existing.cause_code && existing.cause_code !== input.causeCode) {
          const dist = safeJsonParse<Record<string, number>>(st.error_distribution_json, {})
          if ((dist[existing.cause_code] ?? 0) > 0) dist[existing.cause_code] -= 1
          dist[input.causeCode] = (dist[input.causeCode] ?? 0) + 1
          this.deps.knowledge.upsertState(kpId, {
            mastery: st.mastery,
            accuracy: st.accuracy,
            practice_count: st.practice_count,
            correct_count: st.correct_count,
            hint_count: st.hint_count,
            avg_time_sec: st.avg_time_sec,
            last_practiced_at: st.last_practiced_at,
            error_distribution_json: JSON.stringify(dist),
            updated_at: now
          })
        }
      }
    })
    return this.buildResultFromExisting(session, question, { ...existing, cause_code: input.causeCode })
  }

  /* --------------------------------- 结束练习 --------------------------------- */

  finish(sessionId: string): SessionSummaryDTO {
    const row = this.deps.practice.getSession(sessionId)
    if (!row) throw new AppError('NOT_FOUND', '练习不存在')
    const now = nowIso()
    if (row.status === 'in_progress') {
      this.deps.practice.updateSession(sessionId, { status: 'completed', ended_at: now, updated_at: now })
    }
    // 如果是“今日复习”任务对应的会话，完成时同步标记任务完成
    const taskId = safeJsonParse<ResumeState>(row.resume_state_json, {}).taskId
    if (taskId) this.deps.review.completeTask(taskId)
    const session = sessionRowToDTO(this.deps.practice.getSession(sessionId)!)
    const answers = this.deps.practice.listAnswers(sessionId)
    const questionIds = resumeQuestionIds(row)
    const questions = new Map(this.deps.questions.listByIds(questionIds).map((q) => [q.id, q]))

    const byKp = new Map<string, { kpName: string; total: number; correct: number }>()
    for (const a of answers) {
      const kpId = a.kp_id
      if (!kpId) continue
      const q = questions.get(a.question_id)
      const entry = byKp.get(kpId) ?? { kpName: q?.kp_name ?? '知识点', total: 0, correct: 0 }
      entry.total += 1
      if (a.is_correct) entry.correct += 1
      byKp.set(kpId, entry)
    }
    const kpResults = [...byKp.entries()].map(([kpId, v]) => {
      const state = this.deps.knowledge.getState(kpId)
      const mastery = state?.mastery ?? 0.3
      const level: MasteryLevel = state
        ? masteryLevel({ practiceCount: state.practice_count, mastery: state.mastery })
        : 'not_started'
      return { kpId, kpName: v.kpName, total: v.total, correct: v.correct, mastery, level }
    })
    const wrongCount = answers.filter((a) => !a.is_correct).length
    const correctCount = answers.filter((a) => a.is_correct).length
    const encouragement =
      answers.length === 0
        ? '准备好之后随时可以再来挑战哦！'
        : wrongCount === 0
          ? '全部答对，太厉害了！你已经把这部分知识掌握得很棒啦！'
          : `答对了 ${correctCount} 道，错题已经帮你收进错题本啦，弄懂它们就是进步！`
    return {
      session,
      kpResults,
      wrongCount,
      encouragement,
      nextSuggestion:
        wrongCount > 0
          ? '去错题本看看这次的错题，过几天再复习一次会记得更牢。'
          : '可以试试更有挑战的练习，或者过几天再来复习巩固一下。'
    }
  }

  /* --------------------------------- 错题本 --------------------------------- */

  listMistakes(filter: MistakeListInput = {}): MistakeDTO[] {
    return this.deps.mistakes.list(filter).map(mistakeRowToDTO)
  }

  getMistake(id: string): MistakeDetailDTO {
    const row = this.deps.mistakes.get(id)
    if (!row) throw new AppError('NOT_FOUND', '错题不存在或已删除')
    const evidence = this.deps.mistakes.listEvidence(id, 20).map((e) => ({
      id: e.id,
      source: e.source,
      studentAnswer: e.student_answer,
      isCorrect: !!e.is_correct,
      observedAt: e.observed_at
    }))
    return { ...mistakeRowToDTO(row), evidence }
  }

  updateMistake(input: MistakeUpdateInput): { ok: true } {
    const row = this.deps.mistakes.get(input.id)
    if (!row) throw new AppError('NOT_FOUND', '错题不存在或已删除')
    const now = nowIso()
    this.deps.db.tx(() => {
      if (input.action === 'set_mastery') {
        if (!input.masteryStatus) throw new AppError('BAD_REQUEST', '缺少要设置的掌握状态')
        this.deps.mistakes.update(input.id, { mastery_status: input.masteryStatus, updated_at: now })
      } else if (input.action === 'ignore') {
        this.deps.mistakes.update(input.id, { review_status: 'ignored', updated_at: now })
      } else if (input.action === 'restore') {
        this.deps.mistakes.update(input.id, { review_status: 'auto_approved', updated_at: now })
      } else {
        this.deps.mistakes.remove(input.id)
      }
      this.deps.audit?.insert({
        targetType: 'mistake',
        targetId: input.id,
        action: `mistake_${input.action}`,
        before: { reviewStatus: row.review_status, masteryStatus: row.mastery_status },
        after: input.action === 'set_mastery' ? { masteryStatus: input.masteryStatus } : { action: input.action },
        reason: input.reason
      })
    })
    return { ok: true }
  }
}