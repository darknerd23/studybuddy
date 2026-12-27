import type {
  Difficulty,
  QuestionStage,
  QuestionType,
  Subject
} from '@shared/enums'
import {
  EDU_STAGE_LABEL,
  gradeLabelOf,
  normalizeStage,
  STAGE_LABEL,
  STAGES,
  subjectLabel
} from '@shared/enums'
import type { QuestionGenResponse } from '@shared/schemas'
import { QuestionGenResponseSchema } from '@shared/schemas'
import type {
  KpRef,
  QuestionAutoGenerateInput,
  QuestionAutoGenerateResultDTO,
  QuestionBatchDTO,
  QuestionDTO,
  QuestionGenerateInput,
  QuestionListInput
} from '@shared/types'
import type { ModelService } from '../ai/modelService'
import { friendlyModelError } from '../ai/modelService'
import { extractJson, formatValidationErrors, validateWithSchema } from '../ai/validator'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { ChunkRow, TextbookRepo } from '../repositories/textbookRepo'
import type { AuditRepo } from '../repositories/auditRepo'
import type {
  KnowledgeRepo,
  KpMetaRow,
  QuestionBatchRow,
  QuestionRepo,
  QuestionRow
} from '../repositories/learningRepo'
import { masteryLevel, questionRowToDTO } from '../repositories/learningRepo'
import { AppError } from '../util/errors'
import { normalizeForCompare, nowIso, safeJsonParse, truncate, uid } from '../util/helpers'
import { canonicalChoiceAnswer, questionContentHash } from './grading'

/* ------------------------------ 检索与出处核对 ------------------------------ */

interface ContextChunk {
  chunkId: string
  chapterId: string | null
  page: number | null
  paragraph: number | null
  content: string
  kpIds: string[]
  chapterTitle: string | null
}

function kpRefOf(kp: KpMetaRow): { page: number | null; paragraph: number | null; quote: string | null } | null {
  const parsed = safeJsonParse<{ page?: number | null; paragraph?: number | null; quote?: string | null } | null>(
    kp.textbook_ref_json,
    null
  )
  if (!parsed) return null
  return { page: parsed.page ?? null, paragraph: parsed.paragraph ?? null, quote: parsed.quote ?? null }
}

function kpBigrams(name: string): string[] {
  const t = normalizeForCompare(name)
  const out: string[] = []
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2))
  return out
}

/** 从教材文本块中检索与知识点最相关的片段（本地确定性检索，作为出题依据） */
function retrieveContext(textbooks: TextbookRepo, kp: KpMetaRow, chapterTitles: Map<string, string>, max = 3): ContextChunk[] {
  const chunks: ChunkRow[] = textbooks.listChunks(kp.textbook_id)
  const ref = kpRefOf(kp)
  const quoteNorm = ref?.quote ? normalizeForCompare(ref.quote).slice(0, 30) : ''
  const grams = kpBigrams(kp.name)
  const scored = chunks.map((c) => {
    let score = 0
    const kpIds = safeJsonParse<string[]>(c.kp_ids_json, [])
    if (kpIds.includes(kp.kp_id)) score += 6
    const contentNorm = normalizeForCompare(c.content)
    if (contentNorm.includes(normalizeForCompare(kp.name))) score += 4
    if (quoteNorm && contentNorm.includes(quoteNorm)) score += 5
    if (ref?.paragraph != null && c.paragraph === ref.paragraph) score += 4
    if (kp.chapter_id && c.chapter_id === kp.chapter_id) score += 2
    if (grams.length > 0) {
      const hits = grams.filter((g) => contentNorm.includes(g)).length
      score += (hits / grams.length) * 2
    }
    return { chunk: c, score, kpIds }
  })
  const selected = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || (a.chunk.paragraph ?? 0) - (b.chunk.paragraph ?? 0))
    .slice(0, max)
  const toContext = (s: { chunk: ChunkRow; kpIds: string[] }): ContextChunk => ({
    chunkId: s.chunk.id,
    chapterId: s.chunk.chapter_id,
    page: s.chunk.page,
    paragraph: s.chunk.paragraph,
    content: s.chunk.content,
    kpIds: s.kpIds,
    chapterTitle: s.chunk.chapter_id ? (chapterTitles.get(s.chunk.chapter_id) ?? null) : null
  })
  if (selected.length > 0) return selected.map(toContext)

  // 没有文本块时用知识点自带的出处/描述构造上下文（OCR 或旧数据兜底）
  const fallback = [ref?.quote, kp.description].filter((s): s is string => !!s && s.trim().length > 0)
  if (fallback.length === 0) return []
  return [
    {
      chunkId: `kp:${kp.kp_id}`,
      chapterId: kp.chapter_id,
      page: ref?.page ?? null,
      paragraph: ref?.paragraph ?? null,
      content: fallback.join('\n'),
      kpIds: [kp.kp_id],
      chapterTitle: kp.chapter_title
    }
  ]
}

interface GroundingResult {
  ref: KpRef | null
  chapterId: string | null
}

/** 核对引用是否能在检索到的教材片段中逐字找到，找到则返回可追溯出处 */
function groundQuote(kp: KpMetaRow, quote: string, contexts: ContextChunk[]): GroundingResult | null {
  const qNorm = normalizeForCompare(quote)
  if (qNorm.length < 2) return null
  for (const c of contexts) {
    if (normalizeForCompare(c.content).includes(qNorm)) {
      return {
        ref: { page: c.page, paragraph: c.paragraph, quote: truncate(quote.trim(), 120), chapterTitle: c.chapterTitle },
        chapterId: c.chapterId ?? kp.chapter_id
      }
    }
  }
  // 知识点自带的教材原文引用也可作为出处
  const ref = kpRefOf(kp)
  if (ref?.quote && normalizeForCompare(ref.quote).includes(qNorm)) {
    return {
      ref: { page: ref.page, paragraph: ref.paragraph, quote: truncate(quote.trim(), 120), chapterTitle: kp.chapter_title },
      chapterId: kp.chapter_id
    }
  }
  return null
}

/* --------------------------------- 生成计划 --------------------------------- */

interface Slot {
  kp: KpMetaRow
  stage: QuestionStage
  difficulty: Difficulty
  estSeconds: number
}

function stageDistribution(count: number): QuestionStage[] {
  if (count <= 0) return []
  if (count <= 2) return Array<QuestionStage>(count).fill('basic')
  if (count === 3) return ['warmup', 'basic', 'basic']
  if (count === 4) return ['warmup', 'basic', 'basic', 'advanced']
  const warmup = Math.max(1, Math.round(count * 0.15))
  const challenge = Math.max(1, Math.round(count * 0.15))
  let advanced = Math.max(1, Math.round(count * 0.25))
  let basic = count - warmup - advanced - challenge
  if (basic < 1) {
    advanced = Math.max(1, advanced - (1 - basic))
    basic = Math.max(1, count - warmup - advanced - challenge)
  }
  const list: QuestionStage[] = []
  const push = (stage: QuestionStage, n: number): void => {
    for (let i = 0; i < n; i++) list.push(stage)
  }
  push('warmup', warmup)
  push('basic', basic)
  push('advanced', advanced)
  push('challenge', challenge)
  while (list.length < count) list.push('basic')
  return list.slice(0, count)
}

function difficultyFor(mastery: number, practiced: boolean, stage: QuestionStage): Difficulty {
  if (stage === 'warmup') return 'easy'
  if (stage === 'challenge') return 'hard'
  if (stage === 'advanced') return !practiced || mastery < 0.55 ? 'normal' : 'hard'
  if (!practiced) return 'easy'
  return mastery < 0.45 ? 'easy' : 'normal'
}

/** 管理员显式选难度时，题目层次跟着难度走，避免出现“挑战难度的容易题” */
function stageForDifficulty(difficulty: Difficulty): QuestionStage {
  if (difficulty === 'easy') return 'warmup'
  if (difficulty === 'hard') return 'advanced'
  if (difficulty === 'olympiad') return 'challenge'
  return 'basic'
}

/** 一次出题最多多少道；题目多时会分多次调用模型 */
export const QUESTION_COUNT_MAX = 100
/** 单次模型调用最多要几道题（太多会导致输出被截断、校验失败率上升） */
const AI_QUESTIONS_PER_CALL = 6
/** 同时进行的模型调用数：兼顾速度与限流 */
const AI_CALL_CONCURRENCY = 3
/** 涉及的知识点上限：知识点太多时每题覆盖一个会导致调用次数暴涨 */
const MAX_KPS_PER_BATCH = 16

function estSecondsFor(type: QuestionType, stage: QuestionStage): number {
  const base: Record<QuestionType, number> = {
    single_choice: 40,
    multi_choice: 50,
    true_false: 25,
    fill_blank: 45,
    short_answer: 90
  }
  const factor = stage === 'warmup' ? 0.8 : stage === 'challenge' ? 1.3 : 1
  return Math.round(base[type] * factor)
}

/* --------------------------------- 候选题 --------------------------------- */

interface Candidate {
  kp: KpMetaRow
  type: QuestionType
  stem: string
  options: string[] | null
  answer: string
  explanation: string | null
  steps: string[]
  difficulty: Difficulty
  stage: QuestionStage
  estSeconds: number
  ref: KpRef | null
  chapterId: string | null
  source: 'ai' | 'template'
  contentHash: string
  quote: string | null
}

const VALID_TYPES: readonly QuestionType[] = ['single_choice', 'multi_choice', 'fill_blank', 'true_false', 'short_answer']

/** 校验并规范化一道 AI 题目；不合规返回 { error } */
function normalizeAiQuestion(
  item: {
    kpName: string
    type: string
    stem: string
    options: string[]
    answer: string
    explanation: string
    steps: string[]
    difficulty: string
    stage: string
    quote: string
    estSeconds: number
  },
  kp: KpMetaRow,
  contexts: ContextChunk[]
): Candidate | { error: string } {
  if (!VALID_TYPES.includes(item.type as QuestionType)) return { error: '题型不支持' }
  const type = item.type as QuestionType
  const stem = item.stem.trim()
  let answerRaw = item.answer.trim()
  if (stem.length < 4) return { error: '题干过短' }
  if (!answerRaw) return { error: '缺少答案' }

  let options: string[] | null = null
  let answer = answerRaw
  if (type === 'single_choice' || type === 'multi_choice' || type === 'true_false') {
    if (type === 'true_false') {
      const canonical = canonicalChoiceAnswer('true_false', answerRaw, null)
      if (canonical !== '正确' && canonical !== '错误') return { error: '判断题答案必须为正确或错误' }
      answer = canonical
    } else {
      const cleaned = item.options.map((o) => o.trim()).filter(Boolean)
      if (cleaned.length < 2 || cleaned.length > 6) return { error: '选项数量不合法' }
      if (new Set(cleaned.map((o) => normalizeForCompare(o))).size !== cleaned.length) return { error: '选项重复' }
      options = cleaned
      if (type === 'single_choice') {
        const letter = answerRaw.trim().replace(/[.．、)）]/g, '').toUpperCase()
        let idx = -1
        if (/^[A-F]$/.test(letter)) {
          idx = letter.charCodeAt(0) - 65
        } else {
          idx = cleaned.findIndex((o) => normalizeForCompare(o) === normalizeForCompare(answerRaw))
        }
        if (idx < 0 || idx >= cleaned.length) return { error: '单选题答案不在选项中' }
        answer = cleaned[idx]
      } else {
        const canonical = canonicalChoiceAnswer('multi_choice', answerRaw, cleaned)
        if (!canonical) return { error: '多选题答案不合法' }
        answer = canonical
      }
    }
  } else {
    options = null
  }

  const quote = item.quote.trim()
  const grounded = groundQuote(kp, quote, contexts)
  if (!grounded) return { error: '引用无法在教材原文中核对' }

  const stage = (STAGES as readonly string[]).includes(item.stage) ? (item.stage as QuestionStage) : 'basic'
  const difficulty = (['easy', 'normal', 'hard', 'olympiad'] as readonly string[]).includes(item.difficulty)
    ? (item.difficulty as Difficulty)
    : 'normal'
  const steps = item.steps.map((s) => s.trim()).filter(Boolean).slice(0, 4)
  const estSeconds = Math.max(10, Math.min(600, Math.round(item.estSeconds || estSecondsFor(type, stage))))

  return {
    kp,
    type,
    stem: truncate(stem, 480),
    options,
    answer: truncate(answer, 240),
    explanation: item.explanation.trim() ? truncate(item.explanation.trim(), 480) : null,
    steps,
    difficulty,
    stage,
    estSeconds,
    ref: grounded.ref,
    chapterId: grounded.chapterId,
    source: 'ai',
    contentHash: questionContentHash({ type, stem, answer }),
    quote: quote || null
  }
}

/* -------------------------------- 模板出题（离线兜底） -------------------------------- */

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?])|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6)
}

function findDefinition(kp: KpMetaRow, contexts: ContextChunk[]): { sentence: string; body: string; chunk: ContextChunk | null } | null {
  for (const chunk of contexts) {
    for (const sentence of splitSentences(chunk.content)) {
      const m = /^(.{2,16}?)(?:是指|叫做|称为|定义为)[：:，,]?(.+)$/.exec(sentence)
      if (m && normalizeForCompare(m[1]) === normalizeForCompare(kp.name) && m[2].trim().length >= 2) {
        return { sentence, body: m[2].trim(), chunk }
      }
    }
  }
  return null
}

function firstSentence(contexts: ContextChunk[], preferContains?: string): { sentence: string; chunk: ContextChunk | null } | null {
  for (const chunk of contexts) {
    const sentences = splitSentences(chunk.content)
    if (preferContains) {
      const hit = sentences.find((s) => normalizeForCompare(s).includes(normalizeForCompare(preferContains)))
      if (hit) return { sentence: hit, chunk }
    }
    if (sentences[0]) return { sentence: sentences[0], chunk }
  }
  return null
}

const WRONG_TEMPLATES = (name: string): string[] => [
  `学习“${name}”时完全不用看课本，凭感觉猜就可以`,
  `“${name}”只有在考试的时候才会用到，平时用不上`,
  `“${name}”和我们的日常生活没有任何关系`,
  `只要背下“${name}”的名字，不用理解它的意思`
]

function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i--) {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0
    const j = h % (i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function pickTemplateType(stage: QuestionStage, variant: number, hasDefinition: boolean): QuestionType {
  const prefs: Record<QuestionStage, QuestionType[]> = {
    warmup: ['true_false', 'single_choice'],
    basic: hasDefinition ? ['fill_blank', 'single_choice', 'true_false'] : ['single_choice', 'true_false', 'fill_blank'],
    advanced: ['short_answer', 'single_choice', 'fill_blank'],
    challenge: ['short_answer', 'single_choice']
  }
  const list = prefs[stage]
  return list[variant % list.length]
}

function buildTemplateCandidate(
  slot: Slot,
  contexts: ContextChunk[],
  variant: number
): Candidate | null {
  const { kp, stage, difficulty } = slot
  const def = findDefinition(kp, contexts)
  const refInfo = kpRefOf(kp)
  const sentenceInfo = firstSentence(contexts, kp.name)
  const quoteSentence = def?.sentence ?? sentenceInfo?.sentence ?? refInfo?.quote ?? null
  if (!quoteSentence) return null
  const sourceChunk = def?.chunk ?? sentenceInfo?.chunk ?? contexts[0] ?? null
  const ref: KpRef = {
    page: sourceChunk?.page ?? refInfo?.page ?? null,
    paragraph: sourceChunk?.paragraph ?? refInfo?.paragraph ?? null,
    quote: truncate(quoteSentence, 120),
    chapterTitle: sourceChunk?.chapterTitle ?? kp.chapter_title
  }
  const chapterId = sourceChunk?.chapterId ?? kp.chapter_id

  let type = pickTemplateType(stage, variant, !!def)
  let stem = ''
  let options: string[] | null = null
  let answer = ''
  let explanation: string | null = null
  let steps: string[] = []

  if (type === 'fill_blank') {
    if (def) {
      stem = `填一填：______是指${def.body} 横线上应该填什么？`
      answer = kp.name
      steps = ['想一想这句话在描述哪个知识点', `回忆课本里“${kp.name}”的原文`, '把知识点名称写在横线上']
    } else if (normalizeForCompare(quoteSentence).includes(normalizeForCompare(kp.name))) {
      stem = `填一填：${quoteSentence.replace(kp.name, '______')}`
      answer = kp.name
      steps = ['读一读句子，想一想缺少的是哪个知识点', '回忆课本原文，把名称补上']
    } else {
      type = 'single_choice'
    }
    if (partsLength(answer) === 0) type = 'single_choice'
  }

  if (type === 'true_false') {
    const wantFalse = variant % 2 === 1
    if (wantFalse && def && def.sentence.includes('是指')) {
      stem = `判断对错：${def.sentence.replace('是指', '不是指')}`
      answer = '错误'
      explanation = `教材原文是“${def.sentence}”，所以这句话说错啦。`
    } else {
      stem = `判断对错：${quoteSentence}`
      answer = '正确'
      explanation = `这句话和教材原文一致：${ref.quote}`
    }
    options = null
    steps = ['回忆课本里关于这个知识点的原句', '把题目的说法和课本原文比一比', '再判断是对还是错']
  }

  if (type === 'single_choice') {
    const correct = def ? def.sentence : kp.description && kp.description.trim().length >= 4 ? kp.description.trim() : quoteSentence
    const wrongs = WRONG_TEMPLATES(kp.name)
    const picked: string[] = []
    for (let i = 0; i < 3; i++) {
      const candidate = wrongs[(variant + i) % wrongs.length]
      if (normalizeForCompare(candidate) !== normalizeForCompare(correct) && !picked.includes(candidate)) picked.push(candidate)
    }
    // 若正确项恰好与某条干扰项文本相同则换一条干扰项
    while (picked.length < 3) picked.push(`关于“${kp.name}”的说法 ${picked.length + 1}：只要记住名字就好`)
    options = seededShuffle([correct, ...picked], `${kp.kp_id}|${variant}`)
    answer = correct
    stem = `关于“${kp.name}”，下面说法正确的是？`
    explanation = `根据教材原文：${ref.quote}`
    steps = ['回到课本读一读相关原文', '排除和教材说法明显不一致的选项', '选出与课本一致的选项']
  }

  if (type === 'short_answer') {
    const body = def?.body ?? kp.description ?? quoteSentence
    const cleanBody = body.replace(/[。.]$/, '')
    stem =
      stage === 'challenge'
        ? `请用自己的话说一说“${kp.name}”是什么意思，并举一个生活中的例子。`
        : `请用自己的话说一说：“${kp.name}”是什么意思？`
    answer = truncate(cleanBody, 200)
    explanation = `教材原文：${ref.quote}`
    steps = [`先回忆课本里“${kp.name}”的原文`, '抓住最关键的特征或步骤', '用完整、清楚的话写出来']
  }

  return {
    kp,
    type,
    stem,
    options,
    answer,
    explanation,
    steps,
    difficulty,
    stage,
    estSeconds: estSecondsFor(type, stage),
    ref,
    chapterId,
    source: 'template',
    contentHash: questionContentHash({ type, stem, answer }),
    quote: quoteSentence
  }
}

function partsLength(s: string): number {
  return s.trim().length
}

/* -------------------------------- 服务实现 -------------------------------- */

export interface QuestionServiceDeps {
  db: Db
  knowledge: KnowledgeRepo
  questions: QuestionRepo
  textbooks: TextbookRepo
  models: ModelService
  audit?: AuditRepo
  logger?: Logger
}

export class QuestionService {
  constructor(private readonly deps: QuestionServiceDeps) {}

  /** 检索 + 生成（AI 优先，失败/不合规自动降级为本地模板），返回可用的题目批次 */
  async generate(input: QuestionGenerateInput): Promise<QuestionBatchDTO> {
    const count = Math.max(1, Math.min(QUESTION_COUNT_MAX, Math.round(input.count ?? 8)))
    const mode = input.mode ?? 'practice'
    const kps = this.resolveKps(input, count)
    if (kps.length === 0) {
      throw new AppError('NO_CONTENT', '还没有可出题的知识点，请先上传课本并等解析完成')
    }

    const chapterTitles = new Map<string, string>()
    for (const kp of kps) {
      if (kp.chapter_id && kp.chapter_title && !chapterTitles.has(kp.chapter_id)) chapterTitles.set(kp.chapter_id, kp.chapter_title)
    }
    const contextsByKp = new Map<string, ContextChunk[]>()
    for (const kp of kps) contextsByKp.set(kp.kp_id, retrieveContext(this.deps.textbooks, kp, chapterTitles))

    // 生成计划：按知识点轮流分配；选了固定难度时层次统一跟着难度走，否则热身 → 挑战分层
    const fixedDifficulty = input.difficulty && input.difficulty !== 'auto' ? (input.difficulty as Difficulty) : null
    const stages = fixedDifficulty
      ? Array<QuestionStage>(count).fill(stageForDifficulty(fixedDifficulty))
      : stageDistribution(count)
    const slots: Slot[] = stages.map((stage, i) => {
      const kp = kps[i % kps.length]
      const state = this.deps.knowledge.getState(kp.kp_id)
      const practiced = (state?.practice_count ?? 0) > 0
      const mastery = state?.mastery ?? 0.3
      const difficulty = fixedDifficulty ?? difficultyFor(mastery, practiced, stage)
      return { kp, stage, difficulty, estSeconds: estSecondsFor('single_choice', stage) }
    })

    const warnings: string[] = []
    const usedHashes = new Set<string>()
    const aiPool = new Map<string, Candidate[]>()
    let aiUsed = false
    let aiCallFailed = false
    let templateUsed = false
    let droppedByGrounding = 0
    let droppedBySchema = 0
    let modelUsed: string | null = null

    if (this.deps.models.isAvailable()) {
      modelUsed = this.deps.models.getDefaultRow()?.text_model ?? null
      const perKp = new Map<string, Slot[]>()
      for (const slot of slots) {
        const arr = perKp.get(slot.kp.kp_id) ?? []
        arr.push(slot)
        perKp.set(slot.kp.kp_id, arr)
      }

      // 题量大时按“每个知识点每次最多 6 道”切成多次调用，避免一次要太多导致输出被截断
      const chunks: { kp: KpMetaRow; slots: Slot[] }[] = []
      for (const [, kpSlots] of perKp) {
        const kp = kpSlots[0].kp
        if ((contextsByKp.get(kp.kp_id) ?? []).length === 0) continue
        for (let i = 0; i < kpSlots.length; i += AI_QUESTIONS_PER_CALL) {
          chunks.push({ kp, slots: kpSlots.slice(i, i + AI_QUESTIONS_PER_CALL) })
        }
      }

      type ChunkResult = {
        chunk: { kp: KpMetaRow; slots: Slot[] }
        candidates: Candidate[]
        error: unknown
        schemaFailed: boolean
        groundingDropped: number
      }

      const runChunk = async (chunk: { kp: KpMetaRow; slots: Slot[] }): Promise<ChunkResult> => {
        const contexts = contextsByKp.get(chunk.kp.kp_id) ?? []
        let schemaFailed = false
        let groundingTotal = 0
        for (let attempt = 0; attempt < 2; attempt++) {
          let raw: string
          try {
            raw = await this.callModel(chunk.kp, chunk.slots, contexts, input.types)
          } catch (err) {
            return { chunk, candidates: [], error: err, schemaFailed: false, groundingDropped: groundingTotal }
          }
          const parsed = extractJson(raw)
          if (!parsed) {
            schemaFailed = true
            continue
          }
          const validated = validateWithSchema<QuestionGenResponse>(QuestionGenResponseSchema, parsed)
          if (!validated.ok) {
            schemaFailed = true
            this.deps.logger?.warn('question', 'model output schema invalid', formatValidationErrors(validated.errors))
            continue
          }
          const candidates: Candidate[] = []
          let groundingDropped = 0
          for (const item of validated.value.questions) {
            const cand = normalizeAiQuestion(item, chunk.kp, contexts)
            if ('error' in cand) {
              if (cand.error.includes('引用')) groundingDropped += 1
              else schemaFailed = true
              continue
            }
            candidates.push(cand)
          }
          groundingTotal += groundingDropped
          if (candidates.length > 0) {
            return { chunk, candidates, error: null, schemaFailed, groundingDropped: groundingTotal }
          }
          if (groundingDropped === 0) break
        }
        return { chunk, candidates: [], error: null, schemaFailed, groundingDropped: groundingTotal }
      }

      const collected: ChunkResult[] = []
      let cursor = 0
      while (cursor < chunks.length) {
        const group = chunks.slice(cursor, cursor + AI_CALL_CONCURRENCY)
        cursor += group.length
        const results = await Promise.all(group.map((chunk) => runChunk(chunk)))
        collected.push(...results)
        // 模型整体不可用时不再继续排队调用，直接用模板补齐剩下的题
        if (results.some((r) => !!r.error)) break
      }

      for (const result of collected) {
        if (result.error) {
          if (!aiCallFailed) {
            aiCallFailed = true
            const reason =
              result.error instanceof Error ? truncate(friendlyModelError(result.error), 80) : '模型不可用'
            warnings.push(`AI 出题暂时不可用（${reason}），已自动改用本地模板出题`)
            this.deps.logger?.warn('question', 'ai question generation failed, fallback to template', reason)
          }
          continue
        }
        droppedByGrounding += result.groundingDropped
        if (result.schemaFailed) droppedBySchema += 1
        const kpId = result.chunk.kp.kp_id
        const plannedStages = (perKp.get(kpId) ?? []).map((s) => s.stage)
        const pool = aiPool.get(kpId) ?? []
        for (const cand of result.candidates) {
          if (usedHashes.has(cand.contentHash) || pool.some((p) => p.contentHash === cand.contentHash)) continue
          if (this.deps.questions.findByContentHash(cand.contentHash)) continue
          if (this.deps.questions.findDisabledByContentHash(cand.contentHash)) continue
          // 按计划约束阶段与题型偏好（题型不在允许范围内则丢弃）
          if (input.types && input.types.length > 0 && !input.types.includes(cand.type)) continue
          if (!plannedStages.includes(cand.stage)) {
            cand.stage = result.chunk.slots[Math.min(pool.length, result.chunk.slots.length - 1)].stage
          }
          cand.estSeconds = Math.max(10, Math.min(600, cand.estSeconds))
          pool.push(cand)
        }
        if (pool.length > 0) aiPool.set(kpId, pool)
      }

      if (droppedByGrounding > 0) {
        warnings.push(`有 ${droppedByGrounding} 道 AI 题目因为无法核对教材出处被剔除`)
      }
      if (droppedBySchema > 0 && !aiCallFailed) {
        warnings.push(`有 ${droppedBySchema} 道 AI 题目格式不合规被剔除`)
      }
    }

    const chosen: Candidate[] = []
    const variantCounter = new Map<string, number>()
    for (const slot of slots) {
      const pool = aiPool.get(slot.kp.kp_id)
      const aiCandidate = pool?.shift()
      if (aiCandidate) {
        // 让 AI 题目对齐计划的阶段与难度（保持分层节奏）
        aiCandidate.stage = slot.stage
        aiCandidate.difficulty = slot.difficulty
        if (input.types && input.types.length > 0 && !input.types.includes(aiCandidate.type)) {
          // 题型受限时放回并改用模板
          pool?.unshift(aiCandidate)
        } else {
          if (usedHashes.has(aiCandidate.contentHash)) continue
          usedHashes.add(aiCandidate.contentHash)
          aiUsed = true
          chosen.push(aiCandidate)
          continue
        }
      }
      const contexts = contextsByKp.get(slot.kp.kp_id) ?? []
      let filled = false
      for (let attempt = 0; attempt < 8 && !filled; attempt++) {
        const variant = variantCounter.get(slot.kp.kp_id) ?? 0
        variantCounter.set(slot.kp.kp_id, variant + 1)
        const cand = buildTemplateCandidate(slot, contexts, variant)
        if (!cand) break
        if (input.types && input.types.length > 0 && !input.types.includes(cand.type)) continue
        if (usedHashes.has(cand.contentHash)) continue
        if (this.deps.questions.findByContentHash(cand.contentHash)) continue
        // 管理员已停用的题目不再以新题目的身份回到题库
        if (this.deps.questions.findDisabledByContentHash(cand.contentHash)) continue
        usedHashes.add(cand.contentHash)
        templateUsed = true
        chosen.push(cand)
        filled = true
      }
    }

    if (chosen.length === 0) {
      throw new AppError('GENERATE_EMPTY', '暂时没有生成出新的题目，请换一个知识点或先练习已有题目')
    }
    if (templateUsed && modelUsed && !aiCallFailed && !warnings.some((w) => w.includes('模板'))) {
      warnings.push('部分题目由本地模板生成，已标注来源，可在管理中心审核')
    }
    if (chosen.length < count) {
      warnings.push(
        `题库中已有同类题目会自动去重，本次实际生成 ${chosen.length} 道（想多出一些可以多勾几个知识点、按章节出题，或配置 AI 模型出题）`
      )
    }

    const batchId = uid()
    const now = nowIso()
    const kpIds = [...new Set(chosen.map((c) => c.kp.kp_id))]
    const batchRow: QuestionBatchRow = {
      id: batchId,
      mode,
      params_json: JSON.stringify({ count, difficulty: input.difficulty ?? 'auto', types: input.types ?? null, fallback: templateUsed || aiCallFailed }),
      kp_ids_json: JSON.stringify(kpIds),
      ordered_ids_json: null,
      status: 'ready',
      fallback_used: templateUsed || aiCallFailed ? 1 : 0,
      model_used: modelUsed && !templateUsed ? modelUsed : modelUsed,
      created_at: now,
      updated_at: now
    }
    this.deps.db.tx(() => {
      this.deps.questions.insertBatch(batchRow)
      chosen.forEach((cand, index) => {
        const row: QuestionRow = {
          id: uid(),
          textbook_id: cand.kp.textbook_id,
          chapter_id: cand.chapterId,
          kp_id: cand.kp.kp_id,
          batch_id: batchId,
          source: cand.source,
          type: cand.type,
          stem: cand.stem,
          options_json: cand.options ? JSON.stringify(cand.options) : null,
          answer: cand.answer,
          explanation: cand.explanation,
          steps_json: JSON.stringify(cand.steps),
          difficulty: cand.difficulty,
          est_seconds: cand.estSeconds,
          textbook_ref_json: cand.ref ? JSON.stringify(cand.ref) : null,
          stage: cand.stage,
          order_index: index,
          content_hash: cand.contentHash,
          variant_of_question_id: null,
          variant_group_id: null,
          status: 'approved',
          audit_status: cand.source === 'ai' ? 'pending' : 'auto',
          model_used: cand.source === 'ai' ? modelUsed : null,
          created_at: now,
          updated_at: now
        }
        this.deps.questions.insertQuestion(row)
      })
      this.deps.questions.updateBatch(batchId, {
        ordered_ids_json: JSON.stringify(this.deps.questions.listByBatch(batchId).map((q) => q.id))
      })
    })

    const questions = this.deps.questions.listByBatch(batchId).map(questionRowToDTO)
    return {
      batchId,
      questions,
      fallbackUsed: templateUsed || aiCallFailed,
      modelUsed: aiUsed ? modelUsed : null,
      kpIds,
      warnings
    }
  }

  /**
   * 一键自动编排题目：按「教材先后 → 章节 → 知识点」的顺序铺开，
   * 每个知识点先保证 1 道（顺序覆盖），剩余题量优先补给没练过 / 待加强的知识点；
   * 难度与题型分层交给 generate() 的 auto 策略（热身 → 基础 → 提升 → 挑战），
   * 这样学习端不用先手选范围就能直接开测。
   */
  async autoGenerate(input: QuestionAutoGenerateInput = {}): Promise<QuestionAutoGenerateResultDTO> {
    const target = Math.max(5, Math.min(QUESTION_COUNT_MAX, Math.round(input.count ?? 40)))
    const filterIds = new Set((input.textbookIds ?? []).filter(Boolean))
    const rows = this.deps.knowledge
      .listGraphRows()
      .filter((r) => (filterIds.size === 0 ? true : filterIds.has(r.textbook_id)))
    if (rows.length === 0) {
      throw new AppError('NO_CONTENT', '还没有解析完成的教材，先到教材库上传或生成一本教材吧')
    }

    const items = rows.map((r) => {
      const state = this.deps.knowledge.getState(r.kp_id)
      const practiceCount = state?.practice_count ?? Number(r.practice_count ?? 0)
      const mastery = state?.mastery ?? Number(r.mastery ?? 0.3)
      const existingCount = Number(r.question_count ?? 0)
      return {
        row: r,
        practiceCount,
        mastery,
        existingCount,
        planned: 0,
        // 题量分配：题目已够的少补；没练过 / 待加强的多补
        desire: existingCount >= 6 ? 1 : practiceCount === 0 || mastery < 0.45 ? 4 : 2
      }
    })

    let remaining = target
    for (const it of items) {
      if (remaining <= 0) break
      it.planned = 1
      remaining--
    }
    let guard = 0
    while (remaining > 0 && guard < 200) {
      let progressed = false
      for (const it of items) {
        if (remaining <= 0) break
        if (it.planned < it.desire) {
          it.planned++
          remaining--
          progressed = true
        }
      }
      guard++
      if (!progressed) break
    }

    const planned = items.filter((it) => it.planned > 0)
    // 按小批切片：每批 ≤16 个知识点、≤30 道题，既保持教材顺序，也避免单次调用过长
    const groups: { kpIds: string[]; total: number }[] = []
    let current: { kpIds: string[]; total: number } | null = null
    for (const it of planned) {
      if (!current || current.kpIds.length >= 16 || current.total + it.planned > 30) {
        current = { kpIds: [], total: 0 }
        groups.push(current)
      }
      current.kpIds.push(it.row.kp_id)
      current.total += it.planned
    }

    const warnings: string[] = []
    const counts = new Map<string, number>()
    let questions = 0
    let batches = 0
    let fallbackUsed = false
    let modelUsed: string | null = null

    for (const group of groups) {
      try {
        const batch = await this.generate({
          mode: 'practice',
          kpIds: group.kpIds,
          count: group.total,
          difficulty: 'auto'
        })
        batches++
        questions += batch.questions.length
        fallbackUsed = fallbackUsed || batch.fallbackUsed
        if (!modelUsed && batch.modelUsed) modelUsed = batch.modelUsed
        for (const w of batch.warnings) if (!warnings.includes(w)) warnings.push(w)
        for (const q of batch.questions) {
          const key = q.textbookId ?? ''
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      } catch (err) {
        const msg = err instanceof AppError ? err.message : String(err)
        if (!warnings.some((w) => w.includes(msg))) warnings.push(`有一批题目没能生成：${msg}`)
      }
    }

    if (questions === 0) {
      throw new AppError(
        'GENERATE_EMPTY',
        '这次没有生成出新的题目：题库里可能已有同类题目，可以调整题量，或先在教材库补充内容'
      )
    }

    const titleById = new Map<string, string>()
    for (const it of items) titleById.set(it.row.textbook_id ?? '', it.row.textbook_title)

    return {
      target,
      questions,
      kpCount: new Set(planned.map((it) => it.row.kp_id)).size,
      textbookCount: counts.size,
      batches,
      fallbackUsed,
      modelUsed,
      plan: planned.map((it) => ({
        kpId: it.row.kp_id,
        kpName: it.row.name,
        chapterTitle: it.row.chapter_title ?? null,
        textbookId: it.row.textbook_id ?? '',
        textbookTitle: it.row.textbook_title,
        planned: it.planned,
        mastery: it.mastery,
        practiceCount: it.practiceCount,
        existingCount: it.existingCount
      })),
      byTextbook: [...counts.entries()].map(([textbookId, count]) => ({
        textbookId,
        title: titleById.get(textbookId) ?? '未知教材',
        count
      })),
      warnings
    }
  }

  private kpPriority(row: KpMetaRow): number {
    const state = this.deps.knowledge.getState(row.kp_id)
    const practiceCount = state?.practice_count ?? 0
    const mastery = state?.mastery ?? 0.3
    if (practiceCount === 0) return 0.15 + mastery * 0.1
    return mastery
  }

  private resolveKps(input: QuestionGenerateInput, count: number): KpMetaRow[] {
    if (input.kpIds && input.kpIds.length > 0) {
      const metas: KpMetaRow[] = []
      for (const id of input.kpIds) {
        const meta = this.deps.knowledge.getKpMeta(id)
        if (meta) metas.push(meta)
      }
      if (metas.length === 0) throw new AppError('NOT_FOUND', '选中的知识点不存在或教材已删除')
      // 手选也要保证“每个知识点至少能分到一道题”，但不超过知识点总数
      const limit = Math.min(metas.length, Math.max(1, count), MAX_KPS_PER_BATCH)
      if (metas.length <= limit) return metas
      return [...metas].sort((a, b) => this.kpPriority(a) - this.kpPriority(b)).slice(0, limit)
    }

    let candidates = this.deps.knowledge.listPracticeKps(input.textbookId ? { textbookId: input.textbookId } : {})
    if (input.masteryLevels && input.masteryLevels.length > 0) {
      const levels = input.masteryLevels
      candidates = candidates.filter((r) =>
        levels.includes(
          masteryLevel({ practiceCount: Number(r.practice_count ?? 0), mastery: Number(r.mastery ?? 0.3) })
        )
      )
    }
    if (input.chapterIds && input.chapterIds.length > 0) {
      const chapterIds = input.chapterIds
      candidates = candidates.filter((r) => !!r.chapter_id && chapterIds.includes(r.chapter_id))
    }
    if (candidates.length === 0 && ((input.masteryLevels?.length ?? 0) > 0 || (input.chapterIds?.length ?? 0) > 0)) {
      throw new AppError('NO_CONTENT', '所选学习进度/章节里还没有可出题的知识点，换个范围试试')
    }
    const maxKps = Math.min(
      candidates.length,
      MAX_KPS_PER_BATCH,
      Math.max(1, Math.ceil(count / 2)),
      Math.max(1, count)
    )
    const picked = candidates.slice(0, maxKps)
    return picked.map((r) => this.deps.knowledge.getKpMeta(r.kp_id)).filter((m): m is KpMetaRow => !!m)
  }

  private async callModel(
    kp: KpMetaRow,
    slots: Slot[],
    contexts: ContextChunk[],
    types?: QuestionType[]
  ): Promise<string> {
    const subject = (kp.subject as Subject) ?? 'math'
    const stageInfo = kp.stage ?? 'primary'
    const stageText = `${EDU_STAGE_LABEL[normalizeStage(stageInfo)]}${gradeLabelOf(stageInfo, kp.grade)}`
    const excerpt = contexts.map((c, i) => `[片段${i + 1}]（第${c.page ?? '?'}页）\n${truncate(c.content, 600)}`).join('\n\n')
    const plan = slots
      .map((s, i) => `${i + 1}. 阶段:${s.stage}(${STAGE_LABEL[s.stage]}) 难度:${s.difficulty} 建议题型:${(types && types[0]) || (s.stage === 'warmup' ? 'true_false/single_choice' : s.stage === 'basic' ? 'fill_blank/single_choice' : 'short_answer/fill_blank')}`)
      .join('\n')
    const system =
      '你是一名严谨的命题老师，负责根据教材原文出题。' +
      '必须严格遵守：1) 只能依据给定教材片段，不得编造教材之外的事实；' +
      '2) quote 必须是从教材片段中逐字复制的连续原文（不要改写或省略字词）；' +
      '3) single_choice 需要 4 个选项且答案必须是其中某个选项的完整文本；multi_choice 答案用字母如 "A,C"；true_false 答案只能是 "正确" 或 "错误"；' +
      '4) 语言与难度要匹配给定学段与年级（小学要口语化、中学讲清推理、大学与研究生要严谨并可涉及适用条件），题目表述清楚、答案唯一；' +
      '5) 严格只输出 JSON，不要输出解释或 markdown。'
    const user = [
      `学科：${subjectLabel(subject)}，学段年级：${stageText}`,
      `本次只针对知识点：“${kp.name}”`,
      `需要出 ${slots.length} 道题，请按下面的分层计划（顺序尽量对应）：`,
      plan,
      '',
      '输出 JSON 结构：',
      '{"questions":[{"kpName":"知识点名称","type":"single_choice|multi_choice|fill_blank|true_false|short_answer","stem":"题干","options":["选项A","选项B","选项C","选项D"],"answer":"答案","explanation":"解析","steps":["分步提示1","分步提示2"],"difficulty":"easy|normal|hard","stage":"warmup|basic|advanced|challenge","quote":"教材原文连续片段","estSeconds":40}]}',
      '非选择题 options 请填空数组 []。',
      '',
      '教材片段：',
      excerpt
    ].join('\n')
    const res = await this.deps.models.chat('question_generation', {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.5,
      maxTokens: Math.min(8000, 600 + slots.length * 380),
      timeoutMs: 60000,
      json: true
    })
    return res.text
  }

  /* --------------------------------- 题库管理 --------------------------------- */

  listQuestions(filter: QuestionListInput = {}): QuestionDTO[] {
    return this.deps.questions.list(filter).map(questionRowToDTO)
  }

  pendingAuditCount(): number {
    return this.deps.questions.countPendingAudit()
  }

  reviewQuestion(id: string, action: 'approve' | 'reject' | 'disable' | 'restore', reason?: string): QuestionDTO {
    const existing = this.deps.questions.getQuestion(id)
    if (!existing) throw new AppError('NOT_FOUND', '题目不存在')
    const now = nowIso()
    let patch: Partial<QuestionRow>
    if (action === 'approve') patch = { status: 'approved', audit_status: 'approved', updated_at: now }
    else if (action === 'reject') patch = { status: 'disabled', audit_status: 'rejected', updated_at: now }
    else if (action === 'disable') patch = { status: 'disabled', updated_at: now }
    else patch = { status: 'approved', audit_status: existing.audit_status === 'rejected' ? 'approved' : existing.audit_status === 'pending' ? 'approved' : existing.audit_status, updated_at: now }
    this.deps.db.tx(() => {
      this.deps.questions.update(id, patch)
      this.deps.audit?.insert({
        targetType: 'question',
        targetId: id,
        action: `question_${action}`,
        before: { status: existing.status, auditStatus: existing.audit_status },
        after: { status: patch.status ?? existing.status, auditStatus: patch.audit_status ?? existing.audit_status },
        reason
      })
    })
    return questionRowToDTO(this.deps.questions.getQuestion(id)!)
  }

  /** 批量审核：一次处理多道题（通过 / 停用 / 重新启用 / 拒绝），单条失败不影响其它题 */
  bulkReview(
    ids: string[],
    action: 'approve' | 'reject' | 'disable' | 'restore',
    reason?: string
  ): { done: number; failed: number } {
    let done = 0
    let failed = 0
    for (const id of ids) {
      try {
        this.reviewQuestion(id, action, reason)
        done++
      } catch {
        failed++
      }
    }
    return { done, failed }
  }

  /**
   * 批量永久删除题目。
   * 只允许删除“已停用 / 已拒绝”的题：还在用的题必须先停用，避免误删学生正在练的内容。
   * 学生的答题历史保存在 student_answer 里，删除题目不会影响已有成绩与错题记录。
   */
  deleteQuestions(ids: string[]): { deleted: number; skipped: number } {
    const list = [...new Set(ids.filter(Boolean))]
    if (list.length === 0) return { deleted: 0, skipped: 0 }
    const rows = this.deps.questions.listByIds(list)
    const deletable = rows.filter((q) => q.status !== 'approved' || q.audit_status === 'rejected').map((q) => q.id)
    const skipped = rows.length - deletable.length
    if (deletable.length === 0) return { deleted: 0, skipped }
    const deleted = this.deps.db.tx(() => {
      const n = this.deps.questions.deleteByIds(deletable)
      for (const id of deletable) {
        this.deps.audit?.insert({
          targetType: 'question',
          targetId: id,
          action: 'question_delete',
          before: { status: 'disabled' },
          after: { status: 'deleted' },
          reason: '批量永久删除'
        })
      }
      return n
    })
    return { deleted, skipped }
  }

  /**
   * 变式题生成：针对错题所在知识点生成“换一种问法/题面”的新题，并标记与原题的变式关系。
   * 生成失败时返回空数组，由复习组卷回退到原题，不阻塞复习流程。
   */
  async generateVariants(items: { kpId: string; questionId: string | null }[], count: number): Promise<QuestionDTO[]> {
    const kpToOrigin = new Map<string, string | null>()
    for (const item of items) {
      if (!kpToOrigin.has(item.kpId)) kpToOrigin.set(item.kpId, item.questionId)
    }
    const kpIds = [...kpToOrigin.keys()].slice(0, 8)
    if (kpIds.length === 0) return []
    let batch: QuestionBatchDTO
    try {
      batch = await this.generate({
        mode: 'review',
        kpIds,
        count: Math.max(kpIds.length, Math.min(20, count))
      })
    } catch (err) {
      this.deps.logger?.warn('question', 'generate variants failed, fallback to original questions', err)
      return []
    }
    const now = nowIso()
    const out: QuestionDTO[] = []
    this.deps.db.tx(() => {
      for (const q of batch.questions) {
        const origin = q.kpId ? (kpToOrigin.get(q.kpId) ?? null) : null
        if (origin) {
          this.deps.questions.update(q.id, {
            variant_of_question_id: origin,
            variant_group_id: origin,
            updated_at: now
          })
        }
        const row = this.deps.questions.getQuestion(q.id)
        if (row) out.push(questionRowToDTO(row))
      }
    })
    return out
  }

  /** 重新生成一道题：先成功生成新题，再停用旧题，避免失败后题被删空 */
  async regenerateQuestion(id: string): Promise<QuestionBatchDTO> {
    const existing = this.deps.questions.getQuestion(id)
    if (!existing) throw new AppError('NOT_FOUND', '题目不存在')
    if (!existing.kp_id) throw new AppError('BAD_REQUEST', '这道题没有关联知识点，无法重新生成')
    const batch = await this.generate({
      mode: 'review',
      kpIds: [existing.kp_id],
      count: 1,
      difficulty: existing.difficulty as Difficulty
    })
    this.deps.db.tx(() => {
      this.deps.questions.update(id, { status: 'disabled', audit_status: 'rejected', updated_at: nowIso() })
      this.deps.audit?.insert({
        targetType: 'question',
        targetId: id,
        action: 'question_regenerate',
        before: { status: existing.status },
        after: { replacedBy: batch.questions[0]?.id ?? null },
        reason: '管理员重新生成'
      })
    })
    return batch
  }
}