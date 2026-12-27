export const SUBJECTS = ['math', 'chinese', 'english', 'science'] as const
/** 科目标识：内置科目用英文 key，自定义科目直接存中文名（如「微观经济学」） */
export type Subject = string
export const SUBJECT_LABEL: Record<string, string> = {
  math: '数学',
  chinese: '语文',
  english: '英语',
  science: '科学'
}

/** 任意科目 key 的展示名：内置科目走字典，自定义科目原样返回 */
export function subjectLabel(key: string | null | undefined): string {
  if (!key) return '未分类'
  return SUBJECT_LABEL[key] ?? key
}

/* ------------------------- 学段（小学 → 研究生） ------------------------- */

export const EDU_STAGES = ['primary', 'junior', 'senior', 'college', 'graduate'] as const
export type EduStage = (typeof EDU_STAGES)[number]
export const EDU_STAGE_LABEL: Record<EduStage, string> = {
  primary: '小学',
  junior: '初中',
  senior: '高中',
  college: '本科',
  graduate: '研究生'
}
/** 各学段的年级上限（数字年级在学段内从 1 开始，如初中 1=初一） */
export const EDU_STAGE_MAX_GRADE: Record<EduStage, number> = {
  primary: 6,
  junior: 3,
  senior: 3,
  college: 4,
  graduate: 3
}
const STAGE_GRADE_LABEL: Record<EduStage, string[]> = {
  primary: ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级'],
  junior: ['初一', '初二', '初三'],
  senior: ['高一', '高二', '高三'],
  college: ['大一', '大二', '大三', '大四'],
  graduate: ['研一', '研二', '研三']
}

export function normalizeStage(stage: string | null | undefined): EduStage {
  return (EDU_STAGES as readonly string[]).includes(stage ?? '') ? (stage as EduStage) : 'primary'
}

/** 学段 + 年级序号 → 展示文案（如 primary + 2 = 二年级，graduate + 1 = 研一） */
export function gradeLabelOf(stage: string | null | undefined, grade: number | null | undefined): string {
  const s = normalizeStage(stage)
  const g = Number(grade ?? 1)
  const list = STAGE_GRADE_LABEL[s]
  const idx = Math.min(Math.max(1, Number.isFinite(g) ? Math.trunc(g) : 1), EDU_STAGE_MAX_GRADE[s]) - 1
  return list[idx] ?? `${s}${g}`
}

/* ------------------------- 界面模式（按学段自动切换） ------------------------- */

/** kid=小朋友（小学） teen=少年（中学） adult=自学（本硕及以上） */
export const UI_MODES = ['kid', 'teen', 'adult'] as const
export type UiMode = (typeof UI_MODES)[number]
export const UI_MODE_LABEL: Record<UiMode, string> = {
  kid: '小朋友',
  teen: '少年',
  adult: '自学'
}

export function uiModeForStage(stage: string | null | undefined): UiMode {
  const s = normalizeStage(stage)
  if (s === 'junior' || s === 'senior') return 'teen'
  if (s === 'college' || s === 'graduate') return 'adult'
  return 'kid'
}

/**
 * 一个学习者可能同时有小学和研究生教材（比如管理员给自己也建了库），
 * 这里按「最低学段」决定界面：只要有小学内容就保持小朋友界面，最稳妥。
 */
export function uiModeForStages(stages: readonly (string | null | undefined)[] | null | undefined): UiMode {
  const modes = new Set((stages ?? []).map((s) => uiModeForStage(s)))
  if (modes.size === 0) return 'kid'
  if (modes.has('kid')) return 'kid'
  if (modes.has('teen')) return 'teen'
  return 'adult'
}

export const GRADES = [1, 2, 3, 4, 5, 6] as const
export type Grade = (typeof GRADES)[number]
export const GRADE_LABEL: Record<number, string> = {
  1: '一年级',
  2: '二年级',
  3: '三年级',
  4: '四年级',
  5: '五年级',
  6: '六年级'
}

export const FILE_TYPES = ['pdf', 'docx', 'pptx', 'epub', 'image', 'ai'] as const
export type FileType = (typeof FILE_TYPES)[number]
export const FILE_TYPE_LABEL: Record<FileType, string> = {
  pdf: 'PDF',
  docx: 'Word',
  pptx: 'PPT',
  epub: 'EPUB',
  image: '图片',
  ai: '智能生成'
}

export const PARSE_STATUSES = ['pending', 'parsing', 'done', 'failed'] as const
export type ParseStatus = (typeof PARSE_STATUSES)[number]
export const PARSE_STATUS_LABEL: Record<ParseStatus, string> = {
  pending: '排队中',
  parsing: '解析中',
  done: '已解析',
  failed: '解析失败'
}

export const DIFFICULTIES = ['easy', 'normal', 'hard', 'olympiad'] as const
export type Difficulty = (typeof DIFFICULTIES)[number]
export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: '容易',
  normal: '一般',
  hard: '困难',
  olympiad: '奥数级'
}

export const QUESTION_TYPES = ['single_choice', 'multi_choice', 'fill_blank', 'true_false', 'short_answer'] as const
export type QuestionType = (typeof QUESTION_TYPES)[number]

export const CAUSE_TAGS = [
  { code: 'concept_unclear', name: '概念不清', description: '对知识点的定义或含义理解不到位' },
  { code: 'misread', name: '审题错误', description: '没有看清题目要求或漏看关键条件' },
  { code: 'calculation', name: '计算错误', description: '思路正确但计算过程出错' },
  { code: 'method_missing', name: '方法不会', description: '不知道用哪种方法或步骤来解' },
  { code: 'careless', name: '粗心', description: '会做但书写、抄写、符号等疏忽' },
  { code: 'transfer_fail', name: '迁移失败', description: '原题会做，换个情境或问法就不会' }
] as const
export type CauseCode = (typeof CAUSE_TAGS)[number]['code']
export const CAUSE_LABEL: Record<CauseCode, string> = Object.fromEntries(
  CAUSE_TAGS.map((c) => [c.code, c.name])
) as Record<CauseCode, string>

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  single_choice: '单选题',
  multi_choice: '多选题',
  fill_blank: '填空题',
  true_false: '判断题',
  short_answer: '简答题'
}

/** 题目的四个层次：热身 → 基础 → 进阶 → 挑战 */
export const STAGES = ['warmup', 'basic', 'advanced', 'challenge'] as const
export type QuestionStage = (typeof STAGES)[number]
export const STAGE_LABEL: Record<QuestionStage, string> = {
  warmup: '热身',
  basic: '基础',
  advanced: '进阶',
  challenge: '挑战'
}

export const MASTERY_LEVELS = ['not_started', 'weak', 'learning', 'mastered'] as const
export type MasteryLevel = (typeof MASTERY_LEVELS)[number]
export const MASTERY_LEVEL_LABEL: Record<MasteryLevel, string> = {
  not_started: '未练习',
  weak: '待加强',
  learning: '学习中',
  mastered: '已掌握'
}

export const MISTAKE_REVIEW_LABEL: Record<string, string> = {
  auto_approved: '已自动收录',
  pending_parent: '待管理员确认',
  approved: '管理员已确认',
  ignored: '已忽略'
}

export const MISTAKE_MASTERY_LABEL: Record<string, string> = {
  unmastered: '待复习',
  needs_review: '巩固中',
  mastered: '已掌握'
}

export const MISTAKE_SOURCES = ['practice', 'homework', 'review'] as const
export type MistakeSource = (typeof MISTAKE_SOURCES)[number]
export const MISTAKE_SOURCE_LABEL: Record<MistakeSource, string> = {
  practice: '练习',
  homework: '作业照片',
  review: '周期复习'
}

export const MODEL_PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', visionModel: '', needsKey: true },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', visionModel: 'qwen-vl-plus', needsKey: true },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', visionModel: 'gpt-4o-mini', needsKey: true },
  { id: 'ollama', name: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', defaultModel: 'qwen2.5:7b', visionModel: '', needsKey: false },
  { id: 'custom', name: '自定义（OpenAI 兼容）', baseUrl: '', defaultModel: '', visionModel: '', needsKey: true }
] as const
export type ModelProviderId = (typeof MODEL_PROVIDER_PRESETS)[number]['id']

/** 管理员可在设置页修改的普通偏好（内部键如 app.* / parent.* 不允许通过设置接口改写） */
export const USER_SETTING_KEYS = [
  'sound_enabled',
  'voice_enabled',
  'tts_enabled',
  'allow_show_answer',
  'auto_import_homework',
  'cloud_model_allowed',
  'homework_cloud_allowed',
  'active_grade',
  'active_subject'
] as const

export const BACKUP_REASON_LABEL: Record<string, string> = {
  manual: '手动备份',
  auto_daily: '每日自动备份',
  pre_operation: '关键操作前自动备份',
  pre_migration: '数据升级前自动备份',
  pre_restore: '恢复版本前自动备份'
}