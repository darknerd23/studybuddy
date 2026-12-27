import { Type, type Static } from '@sinclair/typebox'

/**
 * 统一的结构化输出 Schema（TypeBox → JSON Schema → Ajv 校验）。
 * 模型输出与 IPC 入参共用这一份定义，避免两处漂移。
 */

/** 教材 AI 增强分析：只允许补充知识点与摘要，且引用必须能在教材原文中找到 */
export const KpEnhanceItemSchema = Type.Object(
  {
    name: Type.String({ minLength: 2, maxLength: 24 }),
    description: Type.String({ maxLength: 200 }),
    chapterTitle: Type.String({ maxLength: 80 }),
    quote: Type.String({ minLength: 2, maxLength: 200 })
  },
  { additionalProperties: false }
)
export const KpEnhanceResponseSchema = Type.Object(
  {
    summary: Type.String({ maxLength: 400 }),
    knowledgePoints: Type.Array(KpEnhanceItemSchema, { maxItems: 40 })
  },
  { additionalProperties: false }
)
export type KpEnhanceResponse = Static<typeof KpEnhanceResponseSchema>

/* --------------------------- 智能生成教材（AI 大纲） --------------------------- */

const SUBJECT_UNION = Type.String({ minLength: 1, maxLength: 30 })
/** 出题/知识点阶段（warmup/basic/...）与学段不是一回事，这里单独命名避免冲突 */
const STAGE_UNION = Type.Union([
  Type.Literal('warmup'),
  Type.Literal('basic'),
  Type.Literal('advanced'),
  Type.Literal('challenge')
])
const EDU_STAGE_UNION = Type.Union([
  Type.Literal('primary'),
  Type.Literal('junior'),
  Type.Literal('senior'),
  Type.Literal('college'),
  Type.Literal('graduate')
])
const GRADE_IN_STAGE = Type.Integer({ minimum: 1, maximum: 6 })

/** 模型返回的教学大纲：单元 + 每单元知识点 */
export const TextbookOutlineResponseSchema = Type.Object(
  {
    title: Type.String({ minLength: 2, maxLength: 80 }),
    summary: Type.String({ maxLength: 600 }),
    chapters: Type.Array(
      Type.Object(
        {
          title: Type.String({ minLength: 1, maxLength: 60 }),
          summary: Type.Optional(Type.String({ maxLength: 400 })),
          knowledgePoints: Type.Array(
            Type.Object(
              {
                name: Type.String({ minLength: 1, maxLength: 40 }),
                description: Type.Optional(Type.String({ maxLength: 600 }))
              },
              { additionalProperties: false }
            ),
            { minItems: 1, maxItems: 12 }
          )
        },
        { additionalProperties: false }
      ),
      { minItems: 2, maxItems: 20 }
    )
  },
  { additionalProperties: false }
)
export type TextbookOutlineResponse = Static<typeof TextbookOutlineResponseSchema>

/** 模型返回的单元详细讲解内容 */
export const TextbookChapterContentSchema = Type.Object(
  {
    knowledgePoints: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 40 }),
          content: Type.String({ minLength: 20, maxLength: 1500 })
        },
        { additionalProperties: false }
      ),
      { minItems: 1, maxItems: 12 }
    )
  },
  { additionalProperties: false }
)
export type TextbookChapterContent = Static<typeof TextbookChapterContentSchema>

const GeneratedKpDraftSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 40 }),
  description: Type.String({ maxLength: 600 })
})

const GeneratedChapterDraftSchema = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 60 }),
  summary: Type.String({ maxLength: 400 }),
  kps: Type.Array(GeneratedKpDraftSchema, { minItems: 1, maxItems: 12 })
})

export const TextbookGenOutlinePayloadSchema = Type.Object({
  stage: EDU_STAGE_UNION,
  grade: GRADE_IN_STAGE,
  subject: SUBJECT_UNION,
  mode: Type.Optional(Type.Union([Type.Literal('edition'), Type.Literal('custom')])),
  edition: Type.Optional(Type.String({ maxLength: 20 })),
  volume: Type.Optional(Type.Union([Type.Literal('upper'), Type.Literal('lower')])),
  requirement: Type.Optional(Type.String({ maxLength: 800 })),
  weeks: Type.Optional(Type.Integer({ minimum: 1, maximum: 52 })),
  depth: Type.Optional(
    Type.Union([Type.Literal('outline'), Type.Literal('standard'), Type.Literal('deep')])
  ),
  referenceTextbookId: Type.Optional(Type.String({ maxLength: 64 })),
  chapterCount: Type.Optional(Type.Integer({ minimum: 4, maximum: 20 }))
})

export const TextbookGenCreatePayloadSchema = Type.Object({
  stage: EDU_STAGE_UNION,
  grade: GRADE_IN_STAGE,
  subject: SUBJECT_UNION,
  mode: Type.Optional(Type.Union([Type.Literal('edition'), Type.Literal('custom')])),
  edition: Type.Optional(Type.String({ maxLength: 20 })),
  volume: Type.Optional(Type.Union([Type.Literal('upper'), Type.Literal('lower')])),
  requirement: Type.Optional(Type.String({ maxLength: 800 })),
  weeks: Type.Optional(Type.Integer({ minimum: 1, maximum: 52 })),
  depth: Type.Optional(
    Type.Union([Type.Literal('outline'), Type.Literal('standard'), Type.Literal('deep')])
  ),
  referenceTextbookId: Type.Optional(Type.String({ maxLength: 64 })),
  chapterCount: Type.Optional(Type.Integer({ minimum: 4, maximum: 20 })),
  outline: Type.Object({
    title: Type.String({ minLength: 1, maxLength: 80 }),
    summary: Type.String({ maxLength: 1000 }),
    chapters: Type.Array(GeneratedChapterDraftSchema, { minItems: 1, maxItems: 20 })
  })
})

/* ------------------------------- 学习者档案 ------------------------------- */

export const LearnerCreatePayloadSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 12 })
})
export const LearnerRenamePayloadSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: 12 })
})

/* --------------------------------- IPC 入参 --------------------------------- */

export const IdPayloadSchema = Type.Object({ id: Type.String({ minLength: 1 }) })
export const TextbookRestoreVersionPayloadSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  versionId: Type.String({ minLength: 1 })
})
export const TextbookImportPathsPayloadSchema = Type.Object({
  paths: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 50 }),
  /** 可选：手动归属的学段 / 年级 / 科目（不填则按文件名猜） */
  stage: Type.Optional(EDU_STAGE_UNION),
  grade: Type.Optional(GRADE_IN_STAGE),
  subject: Type.Optional(Type.String({ maxLength: 30 }))
})
export const ParentSetPinPayloadSchema = Type.Object({
  pin: Type.String({ pattern: '^\\d{4,6}$' })
})
export const ParentVerifyPinPayloadSchema = Type.Object({
  pin: Type.String({ pattern: '^\\d{1,8}$' })
})
export const SettingsSetPayloadSchema = Type.Object({
  key: Type.String({ minLength: 1, maxLength: 64 }),
  value: Type.Unknown()
})
export const ModelSavePayloadSchema = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.String({ minLength: 1, maxLength: 60 }),
  provider: Type.String({ minLength: 1, maxLength: 30 }),
  baseUrl: Type.String({ minLength: 1, maxLength: 300 }),
  apiKey: Type.Optional(Type.String({ maxLength: 500 })),
  clearApiKey: Type.Optional(Type.Boolean()),
  textModel: Type.String({ minLength: 1, maxLength: 120 }),
  visionModel: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
  supportsVision: Type.Optional(Type.Boolean()),
  supportsJsonMode: Type.Optional(Type.Boolean()),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 3000, maximum: 180000 })),
  maxRetries: Type.Optional(Type.Integer({ minimum: 0, maximum: 5 })),
  temperature: Type.Optional(Type.Number({ minimum: 0, maximum: 2 })),
  isDefault: Type.Optional(Type.Boolean()),
  enabled: Type.Optional(Type.Boolean())
})
export const ModelTestPayloadSchema = Type.Object({ id: Type.String({ minLength: 1 }) })
export const JobListPayloadSchema = Type.Optional(
  Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) })
)
export const BackupListPayloadSchema = Type.Optional(
  Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) })
)

/* --------------------------- 阶段 2：出题与练习 --------------------------- */

const QUESTION_TYPE_UNION = Type.Union([
  Type.Literal('single_choice'),
  Type.Literal('multi_choice'),
  Type.Literal('fill_blank'),
  Type.Literal('true_false'),
  Type.Literal('short_answer')
])
const DIFFICULTY_UNION = Type.Union([
  Type.Literal('easy'),
  Type.Literal('normal'),
  Type.Literal('hard'),
  Type.Literal('olympiad')
])
const CAUSE_UNION = Type.Union([
  Type.Literal('concept_unclear'),
  Type.Literal('misread'),
  Type.Literal('calculation'),
  Type.Literal('method_missing'),
  Type.Literal('careless'),
  Type.Literal('transfer_fail')
])

/** 模型出题结构化输出：每道题必须给出教材原文 quote 用于核对出处 */
export const GeneratedQuestionSchema = Type.Object(
  {
    kpName: Type.String({ minLength: 1, maxLength: 24 }),
    type: QUESTION_TYPE_UNION,
    stem: Type.String({ minLength: 4, maxLength: 500 }),
    options: Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 6 }),
    answer: Type.String({ minLength: 1, maxLength: 240 }),
    explanation: Type.String({ maxLength: 500 }),
    steps: Type.Array(Type.String({ maxLength: 240 }), { maxItems: 4 }),
    difficulty: DIFFICULTY_UNION,
    stage: STAGE_UNION,
    quote: Type.String({ maxLength: 240 }),
    estSeconds: Type.Integer({ minimum: 10, maximum: 600 })
  },
  { additionalProperties: false }
)

export const QuestionGenResponseSchema = Type.Object(
  {
    questions: Type.Array(GeneratedQuestionSchema, { maxItems: 20 })
  },
  { additionalProperties: false }
)
export type QuestionGenResponse = Static<typeof QuestionGenResponseSchema>

export const QuestionGeneratePayloadSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal('practice'), Type.Literal('review'), Type.Literal('mistake')])),
  kpIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 200 })),
  textbookId: Type.Optional(Type.String({ minLength: 1 })),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  difficulty: Type.Optional(Type.Union([Type.Literal('auto'), DIFFICULTY_UNION])),
  types: Type.Optional(Type.Array(QUESTION_TYPE_UNION, { maxItems: 5 })),
  masteryLevels: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Literal('not_started'),
        Type.Literal('weak'),
        Type.Literal('learning'),
        Type.Literal('mastered')
      ]),
      { maxItems: 4 }
    )
  ),
  chapterIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 100 }))
})

export const QuestionListPayloadSchema = Type.Optional(
  Type.Object({
    textbookId: Type.Optional(Type.String({ minLength: 1 })),
    kpId: Type.Optional(Type.String({ minLength: 1 })),
    status: Type.Optional(Type.Union([Type.Literal('draft'), Type.Literal('approved'), Type.Literal('disabled')])),
    auditStatus: Type.Optional(
      Type.Union([Type.Literal('auto'), Type.Literal('pending'), Type.Literal('approved'), Type.Literal('rejected')])
    ),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
  })
)

export const QuestionAutoGeneratePayloadSchema = Type.Object({
  count: Type.Optional(Type.Integer({ minimum: 5, maximum: 100 })),
  textbookIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 200 }))
})

export const QuestionBulkReviewPayloadSchema = Type.Object({
  ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 200 }),
  action: Type.Union([
    Type.Literal('approve'),
    Type.Literal('reject'),
    Type.Literal('disable'),
    Type.Literal('restore')
  ]),
  reason: Type.Optional(Type.String({ maxLength: 200 }))
})

export const QuestionDeletePayloadSchema = Type.Object({
  ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 200 })
})

export const LessonGetPayloadSchema = Type.Object({
  kpId: Type.String({ minLength: 1 }),
  refresh: Type.Optional(Type.Boolean())
})

export const LessonDuePayloadSchema = Type.Object({
  kpId: Type.Optional(Type.String({ minLength: 1 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
})

export const LessonReviewPayloadSchema = Type.Object({
  kpId: Type.String({ minLength: 1 }),
  cardId: Type.String({ minLength: 1 }),
  remembered: Type.Boolean()
})

export const QuestionReviewPayloadSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  action: Type.Union([
    Type.Literal('approve'),
    Type.Literal('reject'),
    Type.Literal('disable'),
    Type.Literal('restore')
  ]),
  reason: Type.Optional(Type.String({ maxLength: 200 }))
})

export const PracticeStartPayloadSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal('practice'), Type.Literal('review'), Type.Literal('mistake')])),
  batchId: Type.Optional(Type.String({ minLength: 1 })),
  kpIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 200 })),
  textbookId: Type.Optional(Type.String({ minLength: 1 })),
  mistakeIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 100 })),
  mistakeKpIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 100 })),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 }))
})

export const CoachAskPayloadSchema = Type.Object({
  sessionId: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
  questionId: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
  message: Type.String({ minLength: 1, maxLength: 400 }),
  history: Type.Optional(
    Type.Array(
      Type.Object({
        role: Type.Union([Type.Literal('user'), Type.Literal('assistant')]),
        content: Type.String({ maxLength: 1000 })
      }),
      { maxItems: 8 }
    )
  ),
  answered: Type.Optional(Type.Boolean())
})

export const PracticeAnswerPayloadSchema = Type.Object({
  sessionId: Type.String({ minLength: 1 }),
  questionId: Type.String({ minLength: 1 }),
  answerText: Type.String({ maxLength: 500 }),
  timeSpentSec: Type.Optional(Type.Integer({ minimum: 0, maximum: 7200 })),
  hintCount: Type.Optional(Type.Integer({ minimum: 0, maximum: 5 })),
  hintsViewed: Type.Optional(Type.Array(Type.String({ maxLength: 400 }), { maxItems: 5 })),
  causeCode: Type.Optional(Type.Union([CAUSE_UNION, Type.Null()]))
})

export const PracticeSetCausePayloadSchema = Type.Object({
  sessionId: Type.String({ minLength: 1 }),
  questionId: Type.String({ minLength: 1 }),
  causeCode: CAUSE_UNION
})

export const MistakeListPayloadSchema = Type.Optional(
  Type.Object({
    kpId: Type.Optional(Type.String({ minLength: 1 })),
    textbookId: Type.Optional(Type.String({ minLength: 1 })),
    causeCode: Type.Optional(CAUSE_UNION),
    masteryStatus: Type.Optional(
      Type.Union([Type.Literal('unmastered'), Type.Literal('needs_review'), Type.Literal('mastered')])
    ),
    source: Type.Optional(Type.Union([Type.Literal('practice'), Type.Literal('homework'), Type.Literal('review')])),
    keyword: Type.Optional(Type.String({ maxLength: 60 })),
    includeIgnored: Type.Optional(Type.Boolean()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
  })
)

export const MistakeUpdatePayloadSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  action: Type.Union([
    Type.Literal('set_mastery'),
    Type.Literal('ignore'),
    Type.Literal('restore'),
    Type.Literal('remove')
  ]),
  masteryStatus: Type.Optional(
    Type.Union([Type.Literal('unmastered'), Type.Literal('needs_review'), Type.Literal('mastered')])
  ),
  reason: Type.Optional(Type.String({ maxLength: 200 }))
})

export const KnowledgeGraphPayloadSchema = Type.Optional(
  Type.Object({
    textbookId: Type.Optional(Type.String({ minLength: 1 })),
    onlyWeak: Type.Optional(Type.Boolean())
  })
)

export const PracticeHistoryPayloadSchema = Type.Optional(
  Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })) })
)

export const ReportPayloadSchema = Type.Optional(
  Type.Object({ days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })) })
)

/* ----------------------------- 阶段 4：作业照片 ----------------------------- */

/** 模型从作业 OCR 文本中抽取的题目结构（每道题需给出置信度，用于低置信度路由管理员审核） */
export const HomeworkAiQuestionSchema = Type.Object(
  {
    questionText: Type.String({ minLength: 2, maxLength: 500 }),
    studentAnswer: Type.String({ maxLength: 300 }),
    correctAnswer: Type.String({ maxLength: 300 }),
    kpName: Type.String({ maxLength: 24 }),
    isCorrect: Type.Union([Type.Boolean(), Type.Null()]),
    causeCode: Type.Union([CAUSE_UNION, Type.Null()]),
    suggestion: Type.String({ maxLength: 300 }),
    confidence: Type.Number({ minimum: 0, maximum: 1 })
  },
  { additionalProperties: false }
)

export const HomeworkExtractResponseSchema = Type.Object(
  {
    questions: Type.Array(HomeworkAiQuestionSchema, { maxItems: 30 })
  },
  { additionalProperties: false }
)
export type HomeworkExtractResponse = Static<typeof HomeworkExtractResponseSchema>

export const HomeworkImportPayloadSchema = Type.Object({
  paths: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 }),
  title: Type.Optional(Type.String({ maxLength: 80 })),
  subject: Type.Optional(Type.String({ maxLength: 20 })),
  grade: Type.Optional(Type.Integer({ minimum: 1, maximum: 6 })),
  homeworkDate: Type.Optional(Type.String({ maxLength: 20 }))
})

export const HomeworkReviewPayloadSchema = Type.Object({
  questionId: Type.String({ minLength: 1 }),
  action: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  isCorrect: Type.Optional(Type.Boolean()),
  kpId: Type.Optional(Type.String({ minLength: 1 })),
  causeCode: Type.Optional(Type.Union([CAUSE_UNION, Type.Null()])),
  studentAnswer: Type.Optional(Type.String({ maxLength: 300 })),
  correctAnswer: Type.Optional(Type.String({ maxLength: 300 })),
  suggestion: Type.Optional(Type.String({ maxLength: 300 })),
  reason: Type.Optional(Type.String({ maxLength: 200 }))
})

export const WeaknessPayloadSchema = Type.Optional(
  Type.Object({ days: Type.Optional(Type.Union([Type.Literal(7), Type.Literal(30), Type.Literal(90)])) })
)

export const WeaknessReviewPayloadSchema = Type.Object({
  kpIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 10 }),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 }))
})

/* ------------------------------- 阶段 5：语音 ------------------------------- */

export const VoiceSpeakPayloadSchema = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 600 }),
  rate: Type.Optional(Type.Integer({ minimum: -5, maximum: 5 }))
})
