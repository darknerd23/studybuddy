import type {
  FileType,
  ParseStatus,
  Subject,
  Difficulty,
  MistakeSource,
  QuestionType,
  CauseCode,
  MasteryLevel,
  UiMode
} from './enums'

export interface AppErrorShape {
  code: string
  message: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppErrorShape }

export interface AppInfo {
  name: string
  version: string
  stage: string
  platform: string
  dataDir: string
  dbPath: string
  crashRecovered: boolean
  aiAvailable: boolean
  encryptionAvailable: boolean
}

export interface TextbookSummary {
  id: string
  title: string
  subject: Subject
  grade: number
  /** 学段（primary/junior/senior/college/graduate），老数据为 primary */
  stage: string
  fileName: string
  fileType: FileType
  fileSize: number
  pageCount: number
  parseStatus: ParseStatus
  parseError: string | null
  analysisStatus: string
  currentVersion: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  chapterCount: number
  kpCount: number
}

export interface ChapterDTO {
  id: string
  textbookId: string
  parentId: string | null
  level: number
  orderIndex: number
  title: string
  pageStart: number | null
  pageEnd: number | null
  paragraphCount: number
}

export interface KpRef {
  page: number | null
  paragraph: number | null
  quote: string | null
  chapterTitle?: string | null
}

export interface KnowledgePointDTO {
  id: string
  textbookId: string
  chapterId: string | null
  name: string
  description: string | null
  origin: 'textbook' | 'ai_inferred'
  reviewStatus: 'pending' | 'approved' | 'rejected'
  orderIndex: number
  ref: KpRef | null
  chapterTitle: string | null
}

export interface AnalysisReport {
  generatedAt: string
  modelEnhanced: boolean
  summary: string | null
  warnings: string[]
  stats: {
    pages: number
    chapters: number
    paragraphs: number
    chunks: number
    kps: number
    ocrUsed: boolean
  }
  guessedSubject: Subject | null
  guessedGrade: number | null
}

export interface VersionDTO {
  id: string
  textbookId: string
  versionNo: number
  changeSummary: string | null
  createdAt: string
  isCurrent: boolean
  hasSnapshot: boolean
}

export interface TextbookDetail {
  textbook: TextbookSummary
  report: AnalysisReport | null
  chapters: ChapterDTO[]
  kps: KnowledgePointDTO[]
  versions: VersionDTO[]
}

export interface ImportResult {
  imported: TextbookSummary[]
  duplicates: TextbookSummary[]
  failed: { path: string; error: string }[]
}

export interface JobDTO {
  id: string
  type: string
  status: 'pending' | 'running' | 'paused' | 'done' | 'failed' | 'canceled'
  progress: number
  progressText: string | null
  errorMessage: string | null
  attempts: number
  maxAttempts: number
  textbookId: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface ModelConfigDTO {
  id: string
  name: string
  provider: string
  baseUrl: string
  textModel: string
  visionModel: string | null
  supportsVision: boolean
  supportsJsonMode: boolean
  timeoutMs: number
  maxRetries: number
  temperature: number
  isDefault: boolean
  enabled: boolean
  hasApiKey: boolean
  keyHint: string | null
  createdAt: string
  updatedAt: string
}

export interface ModelConfigInput {
  id?: string
  name: string
  provider: string
  baseUrl: string
  apiKey?: string
  clearApiKey?: boolean
  textModel: string
  visionModel?: string | null
  supportsVision?: boolean
  supportsJsonMode?: boolean
  timeoutMs?: number
  maxRetries?: number
  temperature?: number
  isDefault?: boolean
  enabled?: boolean
}

export interface ModelTestResult {
  ok: boolean
  latencyMs: number
  message: string
  reply?: string
}

export interface BackupDTO {
  id: string
  path: string
  size: number
  reason: string
  createdAt: string
}

export interface ParentStatus {
  hasPin: boolean
}

export interface ParentVerifyResult {
  ok: boolean
  lockedUntil: string | null
  remainingAttempts: number | null
  message: string | null
}

/* ------------------------- 后续阶段共享的数据形状 ------------------------- */

export interface QuestionDTO {
  id: string
  textbookId: string | null
  chapterId: string | null
  kpId: string | null
  kpName?: string | null
  source: 'ai' | 'template' | 'rule'
  type: QuestionType
  stem: string
  options: string[] | null
  answer: string
  explanation: string | null
  steps: string[]
  difficulty: Difficulty
  estSeconds: number
  textbookRef: KpRef | null
  stage: 'warmup' | 'basic' | 'advanced' | 'challenge'
  status: 'draft' | 'approved' | 'disabled'
  auditStatus: 'auto' | 'pending' | 'approved' | 'rejected'
  variantOfQuestionId: string | null
  createdAt: string
}

export interface MistakeDTO {
  id: string
  kpId: string | null
  kpName?: string | null
  chapterId: string | null
  chapterTitle?: string | null
  textbookId?: string | null
  textbookTitle?: string | null
  source: MistakeSource
  stem: string
  options?: string[] | null
  correctAnswer: string | null
  studentAnswer: string | null
  analysis: string | null
  causeCode: CauseCode | null
  causeCodes?: CauseCode[]
  difficulty: Difficulty | null
  confidence: number | null
  reviewStatus: 'auto_approved' | 'pending_parent' | 'approved' | 'ignored'
  masteryStatus: 'unmastered' | 'needs_review' | 'mastered'
  occurrenceCount: number
  firstSeenAt: string
  lastSeenAt: string
}

export interface MistakeDetailDTO extends MistakeDTO {
  evidence: {
    id: string
    source: string
    studentAnswer: string | null
    isCorrect: boolean
    observedAt: string
  }[]
}

/* --------------------------- 阶段 2：图谱 / 出题 / 练习 --------------------------- */

export interface MasteryDTO {
  mastery: number
  accuracy: number
  practiceCount: number
  correctCount: number
  hintCount: number
  avgTimeSec: number
  lastPracticedAt: string | null
  level: MasteryLevel
  errorDistribution: Record<string, number>
}

export interface KnowledgeNodeDTO {
  id: string
  kpId: string
  name: string
  description: string | null
  textbookId: string
  textbookTitle: string
  subject: Subject
  grade: number
  chapterId: string | null
  chapterTitle: string | null
  origin: 'textbook' | 'ai_inferred'
  reviewStatus: 'pending' | 'approved' | 'rejected'
  ref: KpRef | null
  mastery: MasteryDTO
  questionCount: number
}

export interface KnowledgeGraphDTO {
  nodes: KnowledgeNodeDTO[]
  edges: { source: string; target: string; relation: 'related' }[]
  stats: {
    totalKps: number
    practiced: number
    mastered: number
    weak: number
    avgMastery: number
  }
}

export interface QuestionBatchDTO {
  batchId: string
  questions: QuestionDTO[]
  fallbackUsed: boolean
  modelUsed: string | null
  kpIds: string[]
  warnings: string[]
}

/** 一键按教材顺序自动编排题目：按教材→章节→知识点顺序覆盖，并按掌握情况分配题量 */
export interface QuestionAutoGenerateInput {
  /** 目标题量 5–100，默认 40 */
  count?: number
  /** 只在这些教材里出题（不传 = 全部已解析教材） */
  textbookIds?: string[]
}

export interface QuestionAutoGeneratePlanItem {
  kpId: string
  kpName: string
  chapterTitle: string | null
  textbookId: string
  textbookTitle: string
  planned: number
  mastery: number
  practiceCount: number
  existingCount: number
}

export interface QuestionAutoGenerateResultDTO {
  target: number
  questions: number
  kpCount: number
  textbookCount: number
  batches: number
  fallbackUsed: boolean
  modelUsed: string | null
  plan: QuestionAutoGeneratePlanItem[]
  byTextbook: { textbookId: string; title: string; count: number }[]
  warnings: string[]
}

export interface QuestionBulkReviewInput {
  ids: string[]
  action: 'approve' | 'reject' | 'disable' | 'restore'
  reason?: string
}

export interface QuestionBulkResultDTO {
  done: number
  failed: number
}

export interface QuestionDeleteResultDTO {
  deleted: number
  skipped: number
}

/* ------------------------------ 读一读 · 记一记 ------------------------------ */

export interface FlashcardDTO {
  id: string
  front: string
  back: string
  /** 复习盒子：0=新卡，越大越熟（1/3/7/14 天） */
  box: number
  dueAt: string | null
  reps: number
  lapses: number
}

export interface LessonRefDTO {
  quote: string
  page: number | null
}

export interface LessonDTO {
  kpId: string
  kpName: string
  stage: string
  grade: number
  subject: string
  textbookId: string
  textbookTitle: string
  chapterTitle: string | null
  summary: string
  points: string[]
  example: string | null
  refs: LessonRefDTO[]
  cards: FlashcardDTO[]
  source: 'ai' | 'local'
  modelUsed: string | null
  updatedAt: string
}

export interface LessonInput {
  kpId: string
  /** 强制重新生成（换了模型或想要新讲法） */
  refresh?: boolean
}

export interface LessonReviewInput {
  kpId: string
  cardId: string
  remembered: boolean
}

export interface LessonReviewResultDTO {
  cardId: string
  box: number
  dueAt: string
  /** 这一轮还剩多少张到期卡片 */
  remaining: number
  /** 这张卡下次什么时候再见面 */
  nextLabel: string
}

export interface LessonDueCardDTO {
  kpId: string
  kpName: string
  textbookTitle: string
  chapterTitle: string | null
  cardId: string
  front: string
  back: string
  box: number
  dueAt: string | null
  isNew: boolean
}

export interface LessonDueInput {
  kpId?: string
  limit?: number
}

export interface StudyOverviewItemDTO {
  kpId: string
  kpName: string
  stage: string
  grade: number
  subject: string
  textbookId: string
  textbookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  mastery: number
  level: MasteryLevel
  practiceCount: number
  hasLesson: boolean
  cardCount: number
  dueCount: number
}

export interface StudyOverviewDTO {
  items: StudyOverviewItemDTO[]
  lessonCount: number
  cardCount: number
  dueTotal: number
}

export interface QuestionListInput {
  textbookId?: string
  kpId?: string
  status?: 'draft' | 'approved' | 'disabled'
  auditStatus?: 'auto' | 'pending' | 'approved' | 'rejected'
  limit?: number
}

export interface QuestionGenerateInput {
  mode?: 'practice' | 'review' | 'mistake'
  kpIds?: string[]
  textbookId?: string
  /** 出题数量：1–100，题量越大越建议先缩小知识点范围 */
  count?: number
  difficulty?: 'auto' | Difficulty
  types?: QuestionType[]
  /** 按学习进度筛选知识点（未练习 / 待加强 / 学习中 / 已掌握） */
  masteryLevels?: MasteryLevel[]
  /** 按章节筛选知识点 */
  chapterIds?: string[]
}

export type SessionStatus = 'in_progress' | 'completed' | 'abandoned'

export interface SessionDTO {
  id: string
  mode: 'practice' | 'review' | 'mistake'
  batchId: string | null
  grade: number | null
  subject: string | null
  chapterId: string | null
  kpIds: string[]
  status: SessionStatus
  currentIndex: number
  totalCount: number
  correctCount: number
  hintTotal: number
  elapsedSec: number
  startedAt: string
  endedAt: string | null
  updatedAt: string
}

export interface PracticeSessionDTO {
  session: SessionDTO
  questions: QuestionDTO[]
  answers: {
    questionId: string
    answerText: string
    isCorrect: boolean
    score: number
    causeCode: string | null
  }[]
}

export interface PracticeStartInput {
  mode?: 'practice' | 'review' | 'mistake'
  batchId?: string
  kpIds?: string[]
  textbookId?: string
  mistakeIds?: string[]
  /** 按知识点复习错题：只从这些知识点的错题里挑 */
  mistakeKpIds?: string[]
  count?: number
}

/** 错题按知识点聚类后的一组（同一知识点下所有错题的汇总） */
export interface MistakeGroupDTO {
  kpId: string | null
  kpName: string
  textbookId: string | null
  textbookTitle: string | null
  chapterTitle: string | null
  /** 这一组里的错题条数（去重合并后） */
  total: number
  unmastered: number
  needsReview: number
  mastered: number
  /** 累计错过的次数（同一题反复错会累加） */
  occurrenceTotal: number
  topCauses: { code: CauseCode; count: number }[]
  lastSeenAt: string
  sampleStem: string
  mistakeIds: string[]
}

/** 学习端可选练习范围里的一个知识点（带掌握度，方便按进度挑选） */
export interface PracticeScopeKpDTO {
  id: string
  name: string
  stage: string
  grade: number
  subject: Subject
  textbookId: string
  textbookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  mastery: number
  practiceCount: number
  level: MasteryLevel
  questionCount: number
}

/** 学习端「选学段 / 科目 / 单元」所需的数据（不需要管理员权限） */
export interface PracticeScopeDTO {
  stages: string[]
  grades: number[]
  subjects: Subject[]
  kps: PracticeScopeKpDTO[]
}

export interface AnswerInput {
  sessionId: string
  questionId: string
  answerText: string
  timeSpentSec?: number
  hintCount?: number
  hintsViewed?: string[]
  causeCode?: CauseCode | null
}

export interface AnswerResultDTO {
  questionId: string
  isCorrect: boolean
  score: number
  correctAnswer: string
  explanation: string | null
  steps: string[]
  cause: { code: CauseCode; name: string; source: 'self' | 'inferred'; rationale: string } | null
  kp: {
    id: string | null
    name: string | null
    mastery: number
    masteryDelta: number
    level: MasteryLevel
  }
  mistake: { id: string; merged: boolean; occurrenceCount: number } | null
  session: SessionDTO
  encouragement: string
  isLast: boolean
}

export interface SessionSummaryDTO {
  session: SessionDTO
  kpResults: {
    kpId: string
    kpName: string
    total: number
    correct: number
    mastery: number
    level: MasteryLevel
  }[]
  wrongCount: number
  encouragement: string
  nextSuggestion: string
}

export interface PracticeHomeDTO {
  parsedTextbooks: number
  kpCount: number
  practicedKps: number
  masteredKps: number
  weakKps: number
  mistakeCount: number
  pendingMistakes: number
  /** 今日到期需要复习的错题数量（FSRS 调度） */
  dueReviewCount: number
  /** 今日推荐任务：还不熟（未掌握/待加强/学习中）的知识点，最多 16 个，一键即可开练 */
  focusKpIds: string[]
  focusKpCount: number
  activeSession: SessionDTO | null
  canStart: boolean
  message: string | null
  aiAvailable: boolean
}

/* --------------------- 答题页追问边栏（AI 学习教练） --------------------- */

export interface CoachAskInput {
  sessionId?: string | null
  questionId?: string | null
  /** 学生这一次的提问 */
  message: string
  /** 本次对话的历史（前端保存，最多几条） */
  history?: { role: 'user' | 'assistant'; content: string }[]
  /** 学生是否已经作答：作答后可以讲思路 */
  answered?: boolean
}

export interface CoachAskResultDTO {
  reply: string
  /** 提示阶梯：1=只反问，2=给方向，3=给关键一步 */
  level: number
  /** 这道题还能追问几次 */
  remaining: number
  /** 是否被拦下（索要答案 / 跑题），界面可提示「教练不直接给答案」 */
  blocked: boolean
  /** 是否离线兜底（AI 不可用时用题目自带步骤引导） */
  offline: boolean
  /** 可点的下一步追问建议 */
  suggestions: string[]
}

/** 追问记录里的一条真实问答（管理员/自学者用来复盘“卡在哪一步”） */
export interface CoachLogItemDTO {
  id: string
  at: string
  kpId: string | null
  kpName: string | null
  questionStem: string | null
  message: string
  reply: string
  level: number
  /** 学生当时直接索要答案 */
  demandAnswer: boolean
  /** 离线兜底回答 */
  offline: boolean
}

/** 追问沉淀统计：按知识点排行 + 最近问答 + 由此生成的家庭建议 */
export interface CoachInsightDTO {
  days: number
  generatedAt: string
  totals: {
    asks: number
    questions: number
    answerDemands: number
    offline: number
    /** 问到第 2 级以上（说明确实卡住了）的次数 */
    deepAsks: number
  }
  byKp: { kpId: string; name: string; asks: number; answerDemands: number; textbookTitle: string | null }[]
  recent: CoachLogItemDTO[]
  tips: string[]
}

/** 学习活动记录：阅读/闪卡/追问等非做题活动，用于报告里的“学习量”口径 */
export interface StudyActivityDTO {
  kind: string
  count: number
}

export interface MistakeListInput {  kpId?: string
  textbookId?: string
  causeCode?: CauseCode
  masteryStatus?: 'unmastered' | 'needs_review' | 'mastered'
  source?: MistakeSource
  keyword?: string
  includeIgnored?: boolean
  limit?: number
}

export interface MistakeUpdateInput {
  id: string
  action: 'set_mastery' | 'ignore' | 'restore' | 'remove'
  masteryStatus?: 'unmastered' | 'needs_review' | 'mastered'
  reason?: string
}

/* --------------------------- 阶段 3：周期复习 / 学习报告 --------------------------- */

export interface ReviewTaskDTO {
  id: string
  date: string
  status: 'pending' | 'completed'
  dueCount: number
  mistakeIds: string[]
  kpIds: string[]
  createdAt: string
  completedAt: string | null
}

export interface DailyStatDTO {
  date: string
  answered: number
  correct: number
  accuracy: number
}

/** 一周的汇总（周一为一周开始，便于和家长/学习者说“这周比上周”） */
export interface WeekStatDTO {
  /** 周一，YYYY-MM-DD */
  weekStart: string
  /** 周日，YYYY-MM-DD */
  weekEnd: string
  /** 展示用短标签，如 12/15；本周为「本周」 */
  label: string
  answered: number
  correct: number
  accuracy: number
  activeDays: number
  minutes: number
  mistakesNew: number
  /** 与上一周相比的变化；第一周为 null */
  answeredDelta: number | null
  accuracyDelta: number | null
}

export interface WeakKpReportItemDTO {
  kpId: string
  name: string
  chapterTitle: string | null
  textbookTitle: string
  mastery: number
  accuracy: number
  practiceCount: number
  level: MasteryLevel
  errorTop: { code: CauseCode; name: string; count: number }[]
  suggestion: string
}

export interface ReportOverviewDTO {
  practiceSessions: number
  answeredCount: number
  correctCount: number
  accuracy: number
  practiceMinutes: number
  activeDays: number
  mistakesNew: number
  mistakesMastered: number
  reviewsCompleted: number
  masteryAvg: number
  masteredKps: number
  weakKps: number
  totalKps: number
}

export interface ReportDTO {
  days: number
  generatedAt: string
  /** 报告口径：按学习者最低学段推导的界面模式，决定措辞是“学生/学习者/你” */
  uiMode: UiMode
  range: { start: string; end: string }
  overview: ReportOverviewDTO
  daily: DailyStatDTO[]
  /** 近 8 周（含本周）的周对比：看趋势，比看单日数字更能说明坚持的效果 */
  weeks: WeekStatDTO[]
  /** 周环比的一句话总结 */
  weekNote: string
  subjects: { subject: string; label: string; answered: number; accuracy: number }[]
  weakKps: WeakKpReportItemDTO[]
  improvements: { kpId: string; name: string; masteryBefore: number; masteryNow: number; delta: number }[]
  errorCauses: { code: CauseCode | null; name: string; count: number }[]
  suggestions: string[]
}

export interface ReportAiSummaryDTO {
  text: string
  modelUsed: string | null
  generatedAt: string
}

export interface ReportInput {
  days?: number
}

/* --------------------------- 阶段 4：作业照片 / 薄弱点 --------------------------- */

export type QualityIssueCode =
  | 'too_blurry'
  | 'too_dark'
  | 'too_bright'
  | 'glare'
  | 'low_resolution'
  | 'unknown_quality'

export interface HomeworkQualityDTO {
  passed: boolean
  issues: QualityIssueCode[]
  advice: string | null
  score: number
  metrics: {
    width: number
    height: number
    minSide: number
    meanLuma: number | null
    blurScore: number | null
    glareRatio: number | null
  }
}

export type HomeworkBatchStatus = 'processing' | 'completed' | 'partial' | 'needs_retake' | 'failed'

export interface HomeworkQuestionDTO {
  id: string
  pageId: string
  batchId: string
  orderIndex: number
  questionText: string
  studentAnswer: string | null
  correctAnswer: string | null
  isCorrect: boolean | null
  kpId: string | null
  kpName: string | null
  chapterId: string | null
  textbookId: string | null
  causeCode: CauseCode | null
  difficulty: Difficulty | null
  confidence: number
  textbookRef: KpRef | null
  suggestion: string | null
  gradingBasis: string | null
  reviewStatus: 'auto_approved' | 'pending_parent' | 'approved' | 'rejected'
  mistakeId: string | null
  reviewedAt: string | null
  createdAt: string
}

export interface HomeworkPageDTO {
  id: string
  photoId: string
  pageOrder: number
  filePath: string
  fileName: string
  quality: HomeworkQualityDTO | null
  passed: boolean
  ocrText: string | null
  ocrConfidence: number | null
  recognitionStatus: 'pending' | 'recognized' | 'needs_retake' | 'failed_ocr'
  ocrError: string | null
  questions: HomeworkQuestionDTO[]
}

export interface HomeworkBatchSummaryDTO {
  id: string
  title: string
  subject: string | null
  grade: number | null
  homeworkDate: string | null
  status: HomeworkBatchStatus
  note: string | null
  photoCount: number
  questionCount: number
  pendingCount: number
  autoMistakeCount: number
  createdAt: string
  updatedAt: string
}

export interface HomeworkBatchDetailDTO extends HomeworkBatchSummaryDTO {
  pages: HomeworkPageDTO[]
  grading: {
    engine: string
    modelUsed: string | null
    warnings: string[]
    summary: Record<string, unknown> | null
  } | null
}

export interface HomeworkImportInput {
  paths: string[]
  title?: string
  subject?: string
  grade?: number
  homeworkDate?: string
}

export interface HomeworkImportResultDTO {
  batch: HomeworkBatchSummaryDTO
  imported: number
  skipped: { path: string; reason: string }[]
  warnings: string[]
}

export interface HomeworkReviewInput {
  questionId: string
  action: 'approve' | 'reject'
  isCorrect?: boolean
  kpId?: string
  causeCode?: CauseCode | null
  studentAnswer?: string
  correctAnswer?: string
  suggestion?: string
  reason?: string
}

export interface WeaknessItemDTO {
  kpId: string
  name: string
  chapterTitle: string | null
  textbookTitle: string
  mastery: number
  accuracy: number
  masteryLevel: MasteryLevel
  wrongCount: number
  totalCount: number
  homeworkWrongCount: number
  score: number
  topCause: { code: CauseCode; name: string; count: number } | null
  errorTop: { code: CauseCode; name: string; count: number }[]
  trend: { currentAccuracy: number; previousAccuracy: number; delta: number }
  suggestion: string
}

export interface WeaknessReportDTO {
  windowDays: number
  generatedAt: string
  dataCutoffAt: string
  snapshotId: string
  overview: {
    activeKps: number
    weakKps: number
    totalWrong: number
    answeredCount: number
    accuracy: number
  }
  ranking: WeaknessItemDTO[]
  plan: {
    dailyMinutes: number
    focusKpNames: string[]
    steps: string[]
  }
}

export interface WeaknessReviewInput {
  kpIds: string[]
  count?: number
}

/* --------------------------- 阶段 5：语音 / 备份恢复 --------------------------- */

export interface BackupRestoreResultDTO {
  restoredFrom: BackupDTO
  safetyBackup: BackupDTO
  migratedTo: number
}

export interface VoiceSpeakResultDTO {
  ok: true
  backend: 'sapi'
}

export interface VoiceListenStartDTO {
  started: boolean
  error?: string
}

export interface VoiceListenStopDTO {
  text: string | null
  error?: string
}

export interface WeaknessSnapshotDTO {
  id: string
  windowDays: number
  generatedAt: string
  metrics: Record<string, unknown>
  ranking: Record<string, unknown>[]
  plan: Record<string, unknown>
}
/* --------------------------- 智能生成教材（AI 大纲） --------------------------- */

export const TEXTBOOK_EDITIONS = ['人教版', '北师大版', '苏教版', '外研版', '译林版', '沪教版', '科普版'] as const

export type TextbookGenVolume = 'upper' | 'lower'
/** edition：按国内教材版本生成；custom：按用户自己写的要求生成 */
export type TextbookGenMode = 'edition' | 'custom'
/** 生成深度：只出大纲 / 标准（大纲+标准讲解） / 精讲（更长的讲解与例子） */
export type TextbookGenDepth = 'outline' | 'standard' | 'deep'

export interface TextbookGenInput {
  /** 学段：primary / junior / senior / college / graduate */
  stage: string
  /** 学段内的年级序号（1 开始） */
  grade: number
  /** 内置科目 key 或自定义科目名 */
  subject: Subject
  mode?: TextbookGenMode
  /** mode=edition 时必填 */
  edition?: string
  /** mode=edition 时必填 */
  volume?: TextbookGenVolume
  /** mode=custom 时的学习需求描述（目标、背景、想重点学什么） */
  requirement?: string
  /** 期望几周内学完，用于控制单元数量与节奏 */
  weeks?: number
  depth?: TextbookGenDepth
  /** 参照已有教材的单元结构生成（只借结构，不复制内容） */
  referenceTextbookId?: string
  /** 期望的单元/章节数量，默认 8 */
  chapterCount?: number
}

export interface GeneratedKpDraft {
  name: string
  description: string
}

export interface GeneratedChapterDraft {
  title: string
  summary: string
  kps: GeneratedKpDraft[]
}

export interface TextbookOutlineDTO {
  title: string
  summary: string
  chapters: GeneratedChapterDraft[]
  modelUsed: string | null
  warnings: string[]
}

export interface TextbookGenCreateInput extends TextbookGenInput {
  outline: { title: string; summary: string; chapters: GeneratedChapterDraft[] }
}

export interface TextbookGenResultDTO {
  textbook: TextbookSummary
  /** 后台逐单元补充讲解内容的任务 id（为空表示无需补充） */
  jobId: string | null
}

/* ------------------------------- 学习者档案 ------------------------------- */

export interface LearnerProfileDTO {
  id: string
  name: string
  active: boolean
  /** 首次创建的初始档案（沿用原有数据目录，不能删除） */
  primary: boolean
  createdAt: string
  dataDir: string
}

export interface LearnerCreateInput {
  name: string
}

export interface LearnerIdInput {
  id: string
}

export interface LearnerRenameInput {
  id: string
  name: string
}

export interface LearnerSwitchResultDTO {
  ok: boolean
  restarting: boolean
  name: string
}
