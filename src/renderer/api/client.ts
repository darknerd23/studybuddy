import { EVENTS, IPC } from '@shared/ipc'
import type { CauseCode } from '@shared/enums'
import type {
  AnswerInput,
  AnswerResultDTO,
  CoachAskInput,
  CoachAskResultDTO,
  CoachInsightDTO,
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
  IpcResult,
  JobDTO,
  KnowledgeGraphDTO,
  LearnerCreateInput,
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
  PracticeHomeDTO,
  PracticeScopeDTO,
  PracticeSessionDTO,
  PracticeStartInput,
  QuestionBatchDTO,
  QuestionAutoGenerateResultDTO,
  QuestionBulkResultDTO,
  LessonDTO,
  LessonDueCardDTO,
  LessonReviewResultDTO,
  StudyOverviewDTO,
  QuestionBulkReviewInput,
  QuestionDeleteResultDTO,
  QuestionDTO,
  QuestionGenerateInput,
  QuestionListInput,
  ReportAiSummaryDTO,
  ReportDTO,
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

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const res = (await window.study.invoke(channel, payload)) as IpcResult<T>
  if (!res || typeof res !== 'object') {
    throw new ApiError('IPC_ERROR', '应用通信异常，请重试')
  }
  if (!res.ok) throw new ApiError(res.error.code, res.error.message)
  return res.data
}

export const api = {
  appInfo: () => call<AppInfo>(IPC.appInfo),
  openDataDir: () => call<{ opened: boolean; error: string | null }>(IPC.appOpenDataDir),

  settingsGetAll: () => call<Record<string, unknown>>(IPC.settingsGetAll),
  settingsSet: (key: string, value: unknown) => call<Record<string, unknown>>(IPC.settingsSet, { key, value }),

  parentStatus: () => call<ParentStatus>(IPC.parentStatus),
  parentSetPin: (pin: string) => call<ParentStatus>(IPC.parentSetPin, { pin }),
  parentVerifyPin: (pin: string) => call<ParentVerifyResult>(IPC.parentVerifyPin, { pin }),
  parentLock: () => call<{ unlocked: boolean }>(IPC.parentLock),
  parentUnlocked: () => call<{ unlocked: boolean }>(IPC.parentUnlocked),

  pickAndImport: () => call<ImportResult>(IPC.textbookPickAndImport),
  importPaths: (paths: string[], meta?: { stage?: string; grade?: number; subject?: string }) =>
    call<ImportResult>(IPC.textbookImportPaths, { paths, ...(meta ?? {}) }),
  textbookList: (includeDeleted = false) => call<TextbookSummary[]>(IPC.textbookList, { includeDeleted }),
  textbookAiOutline: (input: TextbookGenInput) => call<TextbookOutlineDTO>(IPC.textbookAiOutline, input),
  textbookAiCreate: (input: TextbookGenCreateInput) => call<TextbookGenResultDTO>(IPC.textbookAiCreate, input),
  learnerList: () => call<LearnerProfileDTO[]>(IPC.learnerList),
  learnerCreate: (input: LearnerCreateInput) => call<LearnerProfileDTO>(IPC.learnerCreate, input),
  learnerRename: (input: LearnerRenameInput) => call<LearnerProfileDTO>(IPC.learnerRename, input),
  learnerRemove: (id: string) => call<{ ok: true }>(IPC.learnerRemove, { id }),
  learnerSwitch: (id: string) => call<LearnerSwitchResultDTO>(IPC.learnerSwitch, { id }),
  textbookGet: (id: string) => call<TextbookDetail>(IPC.textbookGet, { id }),
  textbookReparse: (id: string) => call<{ versionNo: number; jobId: string }>(IPC.textbookReparse, { id }),
  textbookDelete: (id: string) => call<{ ok: true }>(IPC.textbookDelete, { id }),
  textbookRestore: (id: string) => call<TextbookSummary>(IPC.textbookRestore, { id }),
  textbookPurge: (id: string) =>
    call<{ deleted: boolean; kps: number; questions: number; mistakes: number }>(IPC.textbookPurge, { id }),
  textbookVersions: (id: string) => call<VersionDTO[]>(IPC.textbookVersions, { id }),
  textbookRestoreVersion: (id: string, versionId: string) =>
    call<TextbookDetail>(IPC.textbookRestoreVersion, { id, versionId }),
  textbookExport: (id: string) => call<{ canceled: boolean; path?: string }>(IPC.textbookExport, { id }),

  modelList: () => call<ModelConfigDTO[]>(IPC.modelList),
  modelSave: (input: ModelConfigInput) => call<ModelConfigDTO>(IPC.modelSave, input),
  modelDelete: (id: string) => call<{ ok: true }>(IPC.modelDelete, { id }),
  modelTest: (id: string) => call<ModelTestResult>(IPC.modelTest, { id }),
  modelSetDefault: (id: string) => call<ModelConfigDTO>(IPC.modelSetDefault, { id }),

  backupCreate: () => call<BackupDTO>(IPC.backupCreate),
  backupList: (limit?: number) => call<BackupDTO[]>(IPC.backupList, limit ? { limit } : undefined),
  backupRestore: (id: string) => call<BackupRestoreResultDTO>(IPC.backupRestore, { id }),

  /* ------------------------------- 阶段 5：语音 ------------------------------- */
  voiceSpeak: (text: string, rate?: number) => call<VoiceSpeakResultDTO>(IPC.voiceSpeak, { text, rate }),
  voiceStop: () => call<{ ok: true }>(IPC.voiceStop),
  voiceListenStart: () => call<VoiceListenStartDTO>(IPC.voiceListenStart),
  voiceListenStop: () => call<VoiceListenStopDTO>(IPC.voiceListenStop),

  jobList: (limit?: number) => call<JobDTO[]>(IPC.jobList, limit ? { limit } : undefined),

  /* ------------------------------- 阶段 2 ------------------------------- */
  knowledgeGraph: (filter?: { textbookId?: string; onlyWeak?: boolean }) =>
    call<KnowledgeGraphDTO>(IPC.knowledgeGraph, filter ?? {}),
  questionGenerate: (input: QuestionGenerateInput) => call<QuestionBatchDTO>(IPC.questionGenerate, input),
  questionAutoGenerate: (input: { count?: number; textbookIds?: string[] }) =>
    call<QuestionAutoGenerateResultDTO>(IPC.questionAutoGenerate, input),
  questionBulkReview: (input: QuestionBulkReviewInput) => call<QuestionBulkResultDTO>(IPC.questionBulkReview, input),
  questionDelete: (ids: string[]) => call<QuestionDeleteResultDTO>(IPC.questionDelete, { ids }),

  /* --------------------------- 读一读 · 记一记 --------------------------- */
  lessonOverview: () => call<StudyOverviewDTO>(IPC.lessonOverview, undefined),
  lessonGet: (kpId: string, refresh = false) => call<LessonDTO>(IPC.lessonGet, { kpId, refresh }),
  lessonDue: (input: { kpId?: string; limit?: number } = {}) => call<LessonDueCardDTO[]>(IPC.lessonDue, input),
  lessonReview: (input: { kpId: string; cardId: string; remembered: boolean }) =>
    call<LessonReviewResultDTO>(IPC.lessonReview, input),
  questionList: (filter?: QuestionListInput) => call<QuestionDTO[]>(IPC.questionList, filter ?? {}),
  questionReview: (id: string, action: 'approve' | 'reject' | 'disable' | 'restore', reason?: string) =>
    call<QuestionDTO>(IPC.questionReview, { id, action, reason }),
  questionRegenerate: (id: string) => call<QuestionBatchDTO>(IPC.questionRegenerate, { id }),

  practiceHome: () => call<PracticeHomeDTO>(IPC.practiceHome),
  practiceScope: () => call<PracticeScopeDTO>(IPC.practiceScope),
  practiceStart: (input: PracticeStartInput = {}) => call<PracticeSessionDTO>(IPC.practiceStart, input),
  practiceActive: () => call<PracticeSessionDTO | null>(IPC.practiceActive),
  practiceGet: (id: string) => call<PracticeSessionDTO>(IPC.practiceGet, { id }),
  coachAsk: (input: CoachAskInput) => call<CoachAskResultDTO>(IPC.coachAsk, input),
  coachInsights: (days = 7) => call<CoachInsightDTO>(IPC.coachInsights, { days }),
  practiceAnswer: (input: AnswerInput) => call<AnswerResultDTO>(IPC.practiceAnswer, input),
  practiceSetCause: (sessionId: string, questionId: string, causeCode: CauseCode) =>
    call<AnswerResultDTO>(IPC.practiceSetCause, { sessionId, questionId, causeCode }),
  practiceFinish: (id: string) => call<SessionSummaryDTO>(IPC.practiceFinish, { id }),
  practiceHistory: (limit?: number) => call<SessionDTO[]>(IPC.practiceHistory, limit ? { limit } : undefined),

  mistakeList: (filter?: MistakeListInput) => call<MistakeDTO[]>(IPC.mistakeList, filter ?? {}),
  mistakeGroups: (filter?: MistakeListInput) => call<MistakeGroupDTO[]>(IPC.mistakeGroups, filter ?? {}),
  mistakeGet: (id: string) => call<MistakeDetailDTO>(IPC.mistakeGet, { id }),
  mistakeUpdate: (input: MistakeUpdateInput) => call<{ ok: true }>(IPC.mistakeUpdate, input),

  /* ------------------------------- 阶段 3 ------------------------------- */
  reviewToday: () => call<ReviewTaskDTO | null>(IPC.reviewToday),
  reportGet: (days = 7) => call<ReportDTO>(IPC.reportGet, { days }),
  reportAiSummary: (days = 7) => call<ReportAiSummaryDTO>(IPC.reportAiSummary, { days }),

  /* ------------------------------- 阶段 4 ------------------------------- */
  homeworkPickAndImport: () => call<HomeworkImportResultDTO | null>(IPC.homeworkPickAndImport),
  homeworkImportPaths: (input: HomeworkImportInput) => call<HomeworkImportResultDTO>(IPC.homeworkImportPaths, input),
  homeworkList: () => call<HomeworkBatchSummaryDTO[]>(IPC.homeworkList),
  homeworkGet: (id: string) => call<HomeworkBatchDetailDTO>(IPC.homeworkGet, { id }),
  homeworkReview: (input: HomeworkReviewInput) => call<HomeworkQuestionDTO>(IPC.homeworkReview, input),
  homeworkReprocess: (id: string) => call<HomeworkBatchSummaryDTO>(IPC.homeworkReprocess, { id }),
  homeworkDelete: (id: string) => call<{ ok: true }>(IPC.homeworkDelete, { id }),
  homeworkExport: (id: string) => call<{ canceled: boolean; path?: string }>(IPC.homeworkExport, { id }),
  weaknessGet: (days: 7 | 30 | 90 = 7) => call<WeaknessReportDTO>(IPC.weaknessGet, { days }),
  weaknessReview: (input: WeaknessReviewInput) =>
    call<{ sessionId: string; questionCount: number; kpNames: string[] }>(IPC.weaknessReview, input),

  onJobUpdate: (listener: (job: JobDTO) => void): (() => void) =>
    window.study.on(EVENTS.jobUpdate, (data) => listener(data as JobDTO)),
  getPathForFile: (file: File): string => window.study.getPathForFile(file)
}

export function errorMessage(err: unknown, fallback = '操作失败，请重试'): string {
  if (err instanceof ApiError) return err.message
  if (err instanceof Error && err.message) return err.message
  return fallback
}
