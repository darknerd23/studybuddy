import { ipcMain, type BrowserWindow, type Dialog, type Shell } from 'electron'
import type { TSchema } from '@sinclair/typebox'
import { IPC } from '@shared/ipc'
import { writeFileSync } from 'node:fs'
import {
  BackupListPayloadSchema,
  HomeworkImportPayloadSchema,
  HomeworkReviewPayloadSchema,
  IdPayloadSchema,
  JobListPayloadSchema,
  KnowledgeGraphPayloadSchema,
  MistakeListPayloadSchema,
  MistakeUpdatePayloadSchema,
  ModelSavePayloadSchema,
  ModelTestPayloadSchema,
  ParentSetPinPayloadSchema,
  ParentVerifyPinPayloadSchema,
  CoachAskPayloadSchema,
  PracticeAnswerPayloadSchema,
  PracticeHistoryPayloadSchema,
  PracticeSetCausePayloadSchema,
  PracticeStartPayloadSchema,
  QuestionGeneratePayloadSchema,
  QuestionAutoGeneratePayloadSchema,
  LessonDuePayloadSchema,
  LessonGetPayloadSchema,
  LessonReviewPayloadSchema,
  QuestionBulkReviewPayloadSchema,
  QuestionDeletePayloadSchema,
  QuestionListPayloadSchema,
  QuestionReviewPayloadSchema,
  ReportPayloadSchema,
  SettingsSetPayloadSchema,
  TextbookImportPathsPayloadSchema,
  TextbookGenCreatePayloadSchema,
  TextbookGenOutlinePayloadSchema,
  LearnerCreatePayloadSchema,
  LearnerRenamePayloadSchema,
  TextbookRestoreVersionPayloadSchema,
  VoiceSpeakPayloadSchema,
  WeaknessPayloadSchema,
  WeaknessReviewPayloadSchema
} from '@shared/schemas'
import type {
  AnswerInput,
  AnswerResultDTO,
  AppInfo,
  BackupDTO,
  BackupRestoreResultDTO,
  HomeworkBatchDetailDTO,
  HomeworkBatchSummaryDTO,
  HomeworkImportInput,
  HomeworkImportResultDTO,
  HomeworkQuestionDTO,
  HomeworkReviewInput,
  ImportResult,
  JobDTO,
  KnowledgeGraphDTO,
  LearnerCreateInput,
  LearnerIdInput,
  LearnerProfileDTO,
  LearnerRenameInput,
  LearnerSwitchResultDTO,
  MistakeDetailDTO,
  MistakeDTO,
  MistakeGroupDTO,
  MistakeListInput,
  MistakeUpdateInput,
  ModelConfigDTO,
  ModelConfigInput,
  ModelTestResult,
  ParentStatus,
  ParentVerifyResult,
  CoachAskInput,
  CoachAskResultDTO,
  CoachInsightDTO,
  PracticeHomeDTO,
  PracticeScopeDTO,
  PracticeSessionDTO,
  PracticeStartInput,
  QuestionBatchDTO,
  QuestionDTO,
  QuestionGenerateInput,
  LessonDTO,
  LessonDueCardDTO,
  LessonDueInput,
  LessonInput,
  LessonReviewInput,
  LessonReviewResultDTO,
  StudyOverviewDTO,
  QuestionAutoGenerateInput,
  QuestionAutoGenerateResultDTO,
  QuestionBulkResultDTO,
  QuestionDeleteResultDTO,
  QuestionBulkReviewInput,
  QuestionListInput,
  ReportAiSummaryDTO,
  ReportDTO,
  ReportInput,
  ReviewTaskDTO,
  SessionDTO,
  SessionSummaryDTO,
  TextbookDetail,
  TextbookGenCreateInput,
  TextbookGenInput,
  TextbookGenResultDTO,
  TextbookOutlineDTO,
  TextbookSummary,
  VersionDTO,
  VoiceListenStartDTO,
  VoiceListenStopDTO,
  VoiceSpeakResultDTO,
  WeaknessReportDTO,
  WeaknessReviewInput
} from '@shared/types'
import { USER_SETTING_KEYS, type CauseCode } from '@shared/enums'
import type { AppContext } from '../app/context'
import type { ProfileService } from '../app/profiles'
import { validateWithSchema, formatValidationErrors } from '../ai/validator'
import { AppError } from '../util/errors'
import { toAppErrorShape } from '../util/errors'
import { jobRowToDTO } from '../queue/taskQueue'

export interface IpcDeps {
  ctx: AppContext
  dialog: Dialog
  shell: Shell
  getWindow: () => BrowserWindow | null
  /** 学习者档案服务（仅桌面运行时注入；测试环境可省略） */
  profiles?: ProfileService
  /** 切换学习者后重启应用 */
  relaunchApp?: () => void
  /** 管理密码/模型等共享设置变更后，同步给其他学习者 */
  onSharedSettingsChanged?: () => void
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || '教材'
}

/** 注册全部 IPC 处理器：统一校验入参、统一包装返回值与错误 */
export function registerIpcHandlers(deps: IpcDeps): void {
  const { ctx } = deps

  /** 管理员专属操作：必须先在主进程内通过管理密码验证（或首次设置密码），渲染进程无法伪造 */
  function requireParent(): void {
    if (!ctx.parentGate.isUnlocked()) {
      throw new AppError('PARENT_LOCKED', '该操作需要先通过管理员验证')
    }
  }

  function parsePayload<T>(schema: TSchema | undefined, payload: unknown): T {
    if (!schema) return payload as T
    const result = validateWithSchema<T>(schema, payload)
    if (!result.ok) {
      throw new AppError('BAD_REQUEST', '请求参数不合法：' + formatValidationErrors(result.errors))
    }
    return result.value
  }

  function handle<TIn, TOut>(channel: string, schema: TSchema | undefined, fn: (input: TIn) => Promise<TOut> | TOut): void {
    ipcMain.handle(channel, async (_event, payload: unknown) => {
      try {
        const input = parsePayload<TIn>(schema, payload)
        const data = await fn(input)
        return { ok: true, data }
      } catch (err) {
        const shape = toAppErrorShape(err)
        if (shape.code === 'INTERNAL') {
          ctx.logger.error('ipc', `handler error: ${channel}`, err)
        } else {
          ctx.logger.warn('ipc', `handler rejected: ${channel}`, { code: shape.code, message: shape.message })
        }
        return { ok: false, error: shape }
      }
    })
  }

  /* ------------------------------- 应用与设置 ------------------------------- */

  handle<undefined, AppInfo>(IPC.appInfo, undefined, () => ctx.info())

  handle<undefined, { opened: boolean; error: string | null }>(IPC.appOpenDataDir, undefined, async () => {
    const error = await deps.shell.openPath(ctx.paths.rootDir)
    return { opened: !error, error: error || null }
  })

  handle<{ key: string; value: unknown }, Record<string, unknown>>(IPC.settingsGetAll, undefined, () =>
    ctx.settings.getUserVisible()
  )

  handle<{ key: string; value: unknown }, Record<string, unknown>>(IPC.settingsSet, SettingsSetPayloadSchema, (input) => {
    requireParent()
    if (!(USER_SETTING_KEYS as readonly string[]).includes(input.key)) {
      throw new AppError('BAD_REQUEST', '该设置项不允许修改')
    }
    ctx.settings.set(input.key, input.value)
    return ctx.settings.getUserVisible()
  })

  /* --------------------------------- 管理员门 --------------------------------- */

  handle<undefined, ParentStatus>(IPC.parentStatus, undefined, () => ctx.parentGate.status())

  handle<{ pin: string }, ParentStatus>(IPC.parentSetPin, ParentSetPinPayloadSchema, (input) => {
    ctx.parentGate.setPin(input.pin)
    ctx.logger.info('parent', 'parent pin set')
    deps.onSharedSettingsChanged?.()
    return ctx.parentGate.status()
  })

  handle<{ pin: string }, ParentVerifyResult>(IPC.parentVerifyPin, ParentVerifyPinPayloadSchema, (input) =>
    ctx.parentGate.verify(input.pin)
  )

  handle<undefined, { unlocked: boolean }>(IPC.parentLock, undefined, () => {
    ctx.parentGate.lock()
    return { unlocked: false }
  })

  handle<undefined, { unlocked: boolean }>(IPC.parentUnlocked, undefined, () => ({
    unlocked: ctx.parentGate.isUnlocked()
  }))

  /* --------------------------------- 教材库 --------------------------------- */

  handle<undefined, ImportResult>(IPC.textbookPickAndImport, undefined, async () => {
    requireParent()
    const win = deps.getWindow()
    const options: Electron.OpenDialogOptions = {
      title: '选择教材文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '支持的教材文件',
          extensions: ['pdf', 'docx', 'pptx', 'epub', 'png', 'jpg', 'jpeg', 'webp', 'bmp']
        }
      ]
    }
    const picked = win ? await deps.dialog.showOpenDialog(win, options) : await deps.dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) {
      return { imported: [], duplicates: [], failed: [] }
    }
    return ctx.textbookService.importFromPaths(picked.filePaths)
  })

  handle<{ paths: string[]; stage?: string; grade?: number; subject?: string }, ImportResult>(
    IPC.textbookImportPaths,
    TextbookImportPathsPayloadSchema,
    (input) => {
      requireParent()
      return ctx.textbookService.importFromPaths(input.paths, {
        stage: input.stage,
        grade: input.grade,
        subject: input.subject
      })
    }
  )

  handle<{ includeDeleted?: boolean } | undefined, TextbookSummary[]>(IPC.textbookList, undefined, (input) =>
    ctx.textbookService.list(!!input?.includeDeleted)
  )

  handle<{ id: string }, TextbookDetail>(IPC.textbookGet, IdPayloadSchema, (input) =>
    ctx.textbookService.getDetail(input.id)
  )

  handle<{ id: string }, { versionNo: number; jobId: string }>(IPC.textbookReparse, IdPayloadSchema, (input) => {
    requireParent()
    return ctx.textbookService.reparse(input.id)
  })

  /* --------------------------- 智能生成教材（AI 大纲） --------------------------- */

  handle<TextbookGenInput, TextbookOutlineDTO>(IPC.textbookAiOutline, TextbookGenOutlinePayloadSchema, (input) => {
    requireParent()
    return ctx.textbookGenService.generateOutline(input)
  })

  handle<TextbookGenCreateInput, TextbookGenResultDTO>(IPC.textbookAiCreate, TextbookGenCreatePayloadSchema, (input) => {
    requireParent()
    const result = ctx.textbookGenService.create(input)
    ctx.audit.insert({
      targetType: 'textbook',
      targetId: result.textbook.id,
      action: 'create',
      after: { title: result.textbook.title, source: 'ai', grade: input.grade, subject: input.subject, edition: input.edition }
    })
    return result
  })

  handle<{ id: string }, { ok: true }>(IPC.textbookDelete, IdPayloadSchema, (input) => {
    requireParent()
    ctx.textbookService.softDelete(input.id)
    return { ok: true as const }
  })

  handle<{ id: string }, TextbookSummary>(IPC.textbookRestore, IdPayloadSchema, (input) => {
    requireParent()
    return ctx.textbookService.restore(input.id)
  })

  handle<{ id: string }, { deleted: boolean; kps: number; questions: number; mistakes: number }>(
    IPC.textbookPurge,
    IdPayloadSchema,
    (input) => {
      requireParent()
      return ctx.textbookService.purge(input.id)
    }
  )

  handle<{ id: string }, VersionDTO[]>(IPC.textbookVersions, IdPayloadSchema, (input) => ctx.textbookService.versions(input.id))

  handle<{ id: string; versionId: string }, TextbookDetail>(
    IPC.textbookRestoreVersion,
    TextbookRestoreVersionPayloadSchema,
    (input) => {
      requireParent()
      return ctx.textbookService.restoreVersion(input.id, input.versionId)
    }
  )

  handle<{ id: string }, { canceled: boolean; path?: string }>(IPC.textbookExport, IdPayloadSchema, async (input) => {
    requireParent()
    const detail = ctx.textbookService.getDetail(input.id)
    const win = deps.getWindow()
    const options: Electron.SaveDialogOptions = {
      title: '导出教材分析报告',
      defaultPath: `${sanitizeFileName(detail.textbook.title)}-分析报告.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    }
    const saved = win ? await deps.dialog.showSaveDialog(win, options) : await deps.dialog.showSaveDialog(options)
    if (saved.canceled || !saved.filePath) return { canceled: true }
    ctx.textbookService.exportMarkdown(input.id, saved.filePath)
    return { canceled: false, path: saved.filePath }
  })

  /* ------------------------------- 模型配置 ------------------------------- */

  handle<undefined, ModelConfigDTO[]>(IPC.modelList, undefined, () => ctx.models.list())

  handle<ModelConfigInput, ModelConfigDTO>(IPC.modelSave, ModelSavePayloadSchema, (input) => {
    requireParent()
    const dto = ctx.models.save(input)
    ctx.logger.info('model', 'model config saved', { id: dto.id, provider: dto.provider, model: dto.textModel })
    deps.onSharedSettingsChanged?.()
    return dto
  })

  handle<{ id: string }, { ok: true }>(IPC.modelDelete, IdPayloadSchema, (input) => {
    requireParent()
    ctx.models.remove(input.id)
    ctx.logger.info('model', 'model config removed', { id: input.id })
    deps.onSharedSettingsChanged?.()
    return { ok: true as const }
  })

  handle<{ id: string }, ModelTestResult>(IPC.modelTest, ModelTestPayloadSchema, (input) => {
    requireParent()
    return ctx.models.test(input.id)
  })

  handle<{ id: string }, ModelConfigDTO>(IPC.modelSetDefault, IdPayloadSchema, (input) => {
    requireParent()
    ctx.models.setDefault(input.id)
    return ctx.models.getDTO(input.id)
  })

  /* ------------------------------- 备份与任务 ------------------------------- */

  handle<undefined, BackupDTO>(IPC.backupCreate, undefined, () => {
    requireParent()
    const row = ctx.backups.create('manual')
    return { id: row.id, path: row.path, size: row.size, reason: row.reason, createdAt: row.created_at }
  })

  handle<{ limit?: number } | undefined, BackupDTO[]>(IPC.backupList, BackupListPayloadSchema, (input) =>
    ctx.backups.list(input?.limit ?? 50)
  )

  handle<{ limit?: number } | undefined, JobDTO[]>(IPC.jobList, JobListPayloadSchema, (input) =>
    ctx.jobs.list(input?.limit ?? 50).map(jobRowToDTO)
  )

  /* --------------------------- 阶段 2：图谱与出题审核 --------------------------- */

  handle<{ textbookId?: string; onlyWeak?: boolean } | undefined, KnowledgeGraphDTO>(
    IPC.knowledgeGraph,
    KnowledgeGraphPayloadSchema,
    (input) => {
      requireParent()
      return ctx.knowledgeService.graph(input ?? {})
    }
  )

  handle<QuestionGenerateInput, QuestionBatchDTO>(IPC.questionGenerate, QuestionGeneratePayloadSchema, (input) => {
    requireParent()
    return ctx.questionService.generate(input)
  })

  handle<QuestionAutoGenerateInput | undefined, QuestionAutoGenerateResultDTO>(
    IPC.questionAutoGenerate,
    QuestionAutoGeneratePayloadSchema,
    (input) => {
      requireParent()
      return ctx.questionService.autoGenerate(input ?? {})
    }
  )

  handle<QuestionListInput | undefined, QuestionDTO[]>(IPC.questionList, QuestionListPayloadSchema, (input) => {
    requireParent()
    return ctx.questionService.listQuestions(input ?? {})
  })

  handle<{ id: string; action: 'approve' | 'reject' | 'disable' | 'restore'; reason?: string }, QuestionDTO>(
    IPC.questionReview,
    QuestionReviewPayloadSchema,
    (input) => {
      requireParent()
      return ctx.questionService.reviewQuestion(input.id, input.action, input.reason)
    }
  )

  handle<QuestionBulkReviewInput, QuestionBulkResultDTO>(
    IPC.questionBulkReview,
    QuestionBulkReviewPayloadSchema,
    (input) => {
      requireParent()
      return ctx.questionService.bulkReview(input.ids, input.action, input.reason)
    }
  )

  handle<{ ids: string[] }, QuestionDeleteResultDTO>(IPC.questionDelete, QuestionDeletePayloadSchema, (input) => {
    requireParent()
    return ctx.questionService.deleteQuestions(input.ids)
  })

  handle<{ id: string }, QuestionBatchDTO>(IPC.questionRegenerate, IdPayloadSchema, (input) => {
    requireParent()
    return ctx.questionService.regenerateQuestion(input.id)
  })

  /* ----------------------------- 阶段 2：练习与错题 ----------------------------- */

  handle<undefined, PracticeHomeDTO>(IPC.practiceHome, undefined, () => ctx.practiceService.home())

  handle<undefined, PracticeScopeDTO>(IPC.practiceScope, undefined, () => ctx.practiceService.scopeOptions())

  handle<PracticeStartInput, PracticeSessionDTO>(IPC.practiceStart, PracticeStartPayloadSchema, (input) =>
    ctx.practiceService.startSession(input)
  )

  handle<undefined, PracticeSessionDTO | null>(IPC.practiceActive, undefined, () => ctx.practiceService.getActive())

  handle<{ id: string }, PracticeSessionDTO>(IPC.practiceGet, IdPayloadSchema, (input) => ctx.practiceService.getSession(input.id))

  handle<CoachAskInput, CoachAskResultDTO>(IPC.coachAsk, CoachAskPayloadSchema, (input) => ctx.coachService.ask(input))

  handle<ReportInput | undefined, CoachInsightDTO>(IPC.coachInsights, ReportPayloadSchema, (input) => {
    requireParent()
    return ctx.coachService.insights(input?.days ?? 7)
  })

  /* --------------------------- 读一读 · 记一记 --------------------------- */
  handle<undefined, StudyOverviewDTO>(IPC.lessonOverview, undefined, () => ctx.lessonService.overview())

  handle<LessonInput, LessonDTO>(IPC.lessonGet, LessonGetPayloadSchema, (input) =>
    ctx.lessonService.lesson(input.kpId, input.refresh ?? false)
  )

  handle<LessonDueInput | undefined, LessonDueCardDTO[]>(IPC.lessonDue, LessonDuePayloadSchema, (input) =>
    ctx.lessonService.dueCards(input ?? {})
  )

  handle<LessonReviewInput, LessonReviewResultDTO>(IPC.lessonReview, LessonReviewPayloadSchema, (input) =>
    ctx.lessonService.reviewCard(input)
  )

  handle<{ kpId: string }, { cleared: boolean }>(IPC.lessonClear, LessonGetPayloadSchema, (input) => {
    requireParent()
    ctx.lessonService.clear(input.kpId)
    return { cleared: true }
  })

  handle<AnswerInput, AnswerResultDTO>(IPC.practiceAnswer, PracticeAnswerPayloadSchema, (input) =>
    ctx.practiceService.answer(input)
  )

  handle<{ sessionId: string; questionId: string; causeCode: CauseCode }, AnswerResultDTO>(
    IPC.practiceSetCause,
    PracticeSetCausePayloadSchema,
    (input) => ctx.practiceService.setAnswerCause(input)
  )

  handle<{ id: string }, SessionSummaryDTO>(IPC.practiceFinish, IdPayloadSchema, (input) => ctx.practiceService.finish(input.id))

  handle<{ limit?: number } | undefined, SessionDTO[]>(IPC.practiceHistory, PracticeHistoryPayloadSchema, (input) =>
    ctx.practiceService.history(input?.limit ?? 20)
  )

  handle<MistakeListInput | undefined, MistakeDTO[]>(IPC.mistakeList, MistakeListPayloadSchema, (input) =>
    ctx.practiceService.listMistakes(input ?? {})
  )

  handle<MistakeListInput | undefined, MistakeGroupDTO[]>(IPC.mistakeGroups, MistakeListPayloadSchema, (input) =>
    ctx.practiceService.mistakeGroups(input ?? {})
  )

  handle<{ id: string }, MistakeDetailDTO>(IPC.mistakeGet, IdPayloadSchema, (input) => ctx.practiceService.getMistake(input.id))

  handle<MistakeUpdateInput, { ok: true }>(IPC.mistakeUpdate, MistakeUpdatePayloadSchema, (input) => {
    requireParent()
    if (input.action === 'remove') {
      try {
        ctx.backups.create('pre_operation')
      } catch (err) {
        ctx.logger.warn('mistake', 'pre_operation backup failed before removing mistake', err)
      }
    }
    return ctx.practiceService.updateMistake(input)
  })

  /* --------------------------- 阶段 3：周期复习与学习报告 --------------------------- */

  handle<undefined, ReviewTaskDTO | null>(IPC.reviewToday, undefined, () => ctx.reviewService.ensureDailyTask())

  handle<ReportInput | undefined, ReportDTO>(IPC.reportGet, ReportPayloadSchema, (input) => {
    requireParent()
    return ctx.reportService.report(input?.days ?? 7)
  })

  handle<ReportInput | undefined, ReportAiSummaryDTO>(IPC.reportAiSummary, ReportPayloadSchema, async (input) => {
    requireParent()
    return ctx.reportService.aiSummary(input?.days ?? 7)
  })

  /* ------------------------- 阶段 4：作业照片与薄弱点分析 ------------------------- */

  handle<undefined, HomeworkImportResultDTO | null>(IPC.homeworkPickAndImport, undefined, async () => {
    requireParent()
    const win = deps.getWindow()
    const options: Electron.OpenDialogOptions = {
      title: '选择作业照片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '作业照片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
    }
    const picked = win ? await deps.dialog.showOpenDialog(win, options) : await deps.dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return null
    try {
      return await ctx.homeworkService.importFromPaths({ paths: picked.filePaths })
    } catch (err) {
      if (err instanceof AppError && err.code === 'DUPLICATE') {
        return { batch: null as unknown as HomeworkBatchSummaryDTO, imported: 0, skipped: picked.filePaths.map((p) => ({ path: p, reason: err.message })), warnings: [err.message] }
      }
      throw err
    }
  })

  handle<HomeworkImportInput, HomeworkImportResultDTO>(IPC.homeworkImportPaths, HomeworkImportPayloadSchema, (input) => {
    requireParent()
    return ctx.homeworkService.importFromPaths(input)
  })

  handle<undefined, HomeworkBatchSummaryDTO[]>(IPC.homeworkList, undefined, () => {
    requireParent()
    return ctx.homeworkService.listBatches()
  })

  handle<{ id: string }, HomeworkBatchDetailDTO>(IPC.homeworkGet, IdPayloadSchema, (input) => {
    requireParent()
    return ctx.homeworkService.getBatch(input.id)
  })

  handle<HomeworkReviewInput, HomeworkQuestionDTO>(IPC.homeworkReview, HomeworkReviewPayloadSchema, (input) => {
    requireParent()
    return ctx.homeworkService.reviewQuestion(input)
  })

  handle<{ id: string }, HomeworkBatchSummaryDTO>(IPC.homeworkReprocess, IdPayloadSchema, (input) => {
    requireParent()
    return ctx.homeworkService.reprocess(input.id)
  })

  handle<{ id: string }, { ok: true }>(IPC.homeworkDelete, IdPayloadSchema, (input) => {
    requireParent()
    try {
      ctx.backups.create('pre_operation')
    } catch (err) {
      ctx.logger.warn('homework', 'pre_operation backup failed before delete', err)
    }
    return ctx.homeworkService.deleteBatch(input.id)
  })

  handle<{ id: string }, { canceled: boolean; path?: string }>(IPC.homeworkExport, IdPayloadSchema, async (input) => {
    requireParent()
    const summary = ctx.homeworkService.getSummary(input.id)
    const win = deps.getWindow()
    const options: Electron.SaveDialogOptions = {
      title: '导出作业分析数据',
      defaultPath: `${sanitizeFileName(summary.title)}-作业数据.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const saved = win ? await deps.dialog.showSaveDialog(win, options) : await deps.dialog.showSaveDialog(options)
    if (saved.canceled || !saved.filePath) return { canceled: true }
    writeFileSync(saved.filePath, ctx.homeworkService.exportBatchJson(input.id), 'utf-8')
    return { canceled: false, path: saved.filePath }
  })

  handle<{ days?: number } | undefined, WeaknessReportDTO>(IPC.weaknessGet, WeaknessPayloadSchema, (input) => {
    requireParent()
    return ctx.weaknessService.report(input?.days ?? 7)
  })

  handle<WeaknessReviewInput, { sessionId: string; questionCount: number; kpNames: string[] }>(
    IPC.weaknessReview,
    WeaknessReviewPayloadSchema,
    async (input) => {
      requireParent()
      const rows = ctx.knowledge.listGraphRows()
      const kpNames: string[] = []
      for (const kpId of input.kpIds) {
        const row = rows.find((r) => r.kp_id === kpId)
        if (!row) throw new AppError('NOT_FOUND', '选择的知识点不存在或教材已删除')
        kpNames.push(row.name)
      }
      try {
        ctx.backups.create('pre_operation')
      } catch (err) {
        ctx.logger.warn('weakness', 'pre_operation backup failed before review start', err)
      }
      const started = await ctx.practiceService.startSession({
        mode: 'practice',
        kpIds: input.kpIds,
        count: input.count ?? 6
      })
      return { sessionId: started.session.id, questionCount: started.questions.length, kpNames }
    }
  )

  /* --------------------------- 阶段 5：备份恢复与语音 --------------------------- */

  handle<{ id: string }, BackupRestoreResultDTO>(IPC.backupRestore, IdPayloadSchema, async (input) => {
    requireParent()
    await ctx.queue.whenIdle(4000)
    if (!ctx.queue.isIdle()) {
      throw new AppError('BUSY', '后台任务仍在处理中，请等待任务完成后再恢复备份')
    }
    return ctx.backups.restore(input.id)
  })

  handle<{ text: string; rate?: number }, VoiceSpeakResultDTO>(IPC.voiceSpeak, VoiceSpeakPayloadSchema, (input) =>
    ctx.voiceService.speak(input)
  )

  handle<undefined, { ok: true }>(IPC.voiceStop, undefined, () => ctx.voiceService.stopSpeaking())

  handle<undefined, VoiceListenStartDTO>(IPC.voiceListenStart, undefined, () => ctx.voiceService.listenStart())

  handle<undefined, VoiceListenStopDTO>(IPC.voiceListenStop, undefined, () => ctx.voiceService.listenStop())

  /* ------------------------------ 学习者档案（账号） ------------------------------ */

  function requireProfiles(): ProfileService {
    if (!deps.profiles) throw new AppError('UNSUPPORTED', '当前环境不支持学习者管理')
    return deps.profiles
  }

  handle<undefined, LearnerProfileDTO[]>(IPC.learnerList, undefined, () => requireProfiles().list())

  handle<LearnerCreateInput, LearnerProfileDTO>(IPC.learnerCreate, LearnerCreatePayloadSchema, (input) => {
    requireParent()
    const created = requireProfiles().create(input.name)
    ctx.logger.info('profile', 'learner created', { id: created.id, name: created.name })
    return created
  })

  handle<LearnerRenameInput, LearnerProfileDTO>(IPC.learnerRename, LearnerRenamePayloadSchema, (input) => {
    requireParent()
    return requireProfiles().rename(input.id, input.name)
  })

  handle<LearnerIdInput, { ok: true }>(IPC.learnerRemove, IdPayloadSchema, (input) => {
    requireParent()
    requireProfiles().remove(input.id)
    return { ok: true as const }
  })

  handle<LearnerIdInput, LearnerSwitchResultDTO>(IPC.learnerSwitch, IdPayloadSchema, (input) => {
    const profile = requireProfiles().switchTo(input.id)
    ctx.logger.info('profile', 'switch learner', { id: profile.id, name: profile.name })
    // 切换学习者需要换一套数据目录，这里重启应用让新的档案生效
    deps.relaunchApp?.()
    return { ok: true, restarting: !!deps.relaunchApp, name: profile.name }
  })
}
