import { createHash } from 'node:crypto'
import type { EduStage, Subject } from '@shared/enums'
import {
  EDU_STAGE_LABEL,
  EDU_STAGE_MAX_GRADE,
  gradeLabelOf,
  normalizeStage,
  subjectLabel
} from '@shared/enums'
import { TextbookChapterContentSchema, TextbookOutlineResponseSchema } from '@shared/schemas'
import type { TextbookChapterContent, TextbookOutlineResponse } from '@shared/schemas'
import type {
  GeneratedChapterDraft,
  TextbookGenCreateInput,
  TextbookGenDepth,
  TextbookGenInput,
  TextbookGenMode,
  TextbookGenResultDTO,
  TextbookGenVolume,
  TextbookOutlineDTO,
  TextbookSummary
} from '@shared/types'
import type { ModelService } from '../ai/modelService'
import { friendlyModelError } from '../ai/modelService'
import { extractJson, formatValidationErrors, validateWithSchema } from '../ai/validator'
import type { Db } from '../db/connection'
import type { Logger } from '../logging/logger'
import type { JobContext, TaskQueue } from '../queue/taskQueue'
import type { JobRepo, JobRow } from '../repositories/jobRepo'
import type { ChapterRow, ChunkRow, KpRow, TextbookRepo, TextbookRow } from '../repositories/textbookRepo'
import { AppError, ModelError } from '../util/errors'
import { nowIso, safeJsonParse, truncate, uid } from '../util/helpers'

export interface TextbookGenDeps {
  db: Db
  textbooks: TextbookRepo
  jobs: JobRepo
  queue: TaskQueue
  models: ModelService
  logger?: Logger
}

const OUTLINE_SYSTEM =
  '你是国内资深教研员与课程设计专家，熟悉从小学到研究生各学段国内主流教材（人教版、北师大版、苏教版、外研版等）的编排体系与课程标准，' +
  '也熟悉大学与研究生阶段的学科教材与经典参考书的组织结构。' +
  '你输出的内容要能直接用于教学与练习出题：知识点颗粒度小、表述具体、符合对应学段难度，不超纲、不编造教材外的专用页码。' +
  '不要假定学习者是小学生：按给定学段与科目调整语言深度与学术严谨度。' +
  '严格只输出 JSON，不要输出任何解释或 Markdown 代码块。'

const OUTLINE_CUSTOM_SYSTEM =
  '你是国内顶尖的课程设计师，擅长把一个模糊的学习愿望拆成可以落地执行的教学大纲：先定位学习者起点与目标，再按认知顺序安排单元与知识点。' +
  '你的设计遵循现代学习科学：从具体到抽象、先易后难、每单元有明确可检验的学习成果、重要概念反复螺旋出现。' +
  '知识点要颗粒度小、能独立出题；不要堆砌空泛口号，也不要编造不存在的教材章节。' +
  '严格只输出 JSON，不要输出任何解释或 Markdown 代码块。'

const CONTENT_SYSTEM =
  '你是国内资深教师与教材作者，负责编写教材单元的详细教学内容，供后续出题与自学使用。' +
  '讲解要具体、可教可练：先给定义/规则，再给一个贴近实际的例子，最后点出学习者常见错误。' +
  '语言简洁、有条理；按给定学段调整深度（小学要口语化、多用生活例子；中学要讲清推理；大学与研究生要有严谨表述与适用条件）。' +
  '不要输出与知识点无关的寒暄。' +
  '严格只输出 JSON，不要输出任何解释或 Markdown 代码块。'

function volumeLabel(volume: 'upper' | 'lower'): string {
  return volume === 'upper' ? '上册' : '下册'
}

type NormalizedGenInput = TextbookGenInput & {
  mode: TextbookGenMode
  depth: TextbookGenDepth
  stage: EduStage
  edition: string
  volume: TextbookGenVolume
  chapterCount: number
  requirement: string
}

/** 统一整理生成参数：默认走教材版本模式、标准深度，学段内年级做上下限约束 */
function normalizeGenInput<T extends TextbookGenInput>(input: T): T & NormalizedGenInput {
  const stage = normalizeStage(input.stage)
  const maxGrade = EDU_STAGE_MAX_GRADE[stage]
  const grade = Math.min(Math.max(1, Math.trunc(Number(input.grade) || 1)), maxGrade)
  const mode: TextbookGenMode = input.mode === 'custom' ? 'custom' : 'edition'
  const requirement = (input.requirement ?? '').trim()
  if (mode === 'custom' && !requirement) throw new AppError('BAD_INPUT', '请先写下你想学什么（学习需求不能为空）')
  const weeks = Math.min(Math.max(1, Math.trunc(Number(input.weeks ?? 0)) || 0), 52)
  const chapterCount = Math.min(
    Math.max(
      4,
      Math.trunc(Number(input.chapterCount ?? 0)) || (weeks > 0 ? Math.min(16, Math.max(4, Math.ceil(weeks / 2))) : 8)
    ),
    20
  )
  return {
    ...input,
    mode,
    depth: input.depth === 'outline' ? 'outline' : input.depth === 'deep' ? 'deep' : 'standard',
    stage,
    grade,
    subject: (input.subject ?? '').trim() || 'math',
    requirement,
    edition: (input.edition ?? '').trim() || '人教版',
    volume: input.volume === 'lower' ? 'lower' : 'upper',
    weeks: weeks || undefined,
    chapterCount
  }
}

/** 教材的展示名：版本模式「人教版·高二数学上册」，需求模式「自定义·操作系统·期末冲刺」 */
function canonicalTitle(input: NormalizedGenInput): string {
  const stageGrade = `${EDU_STAGE_LABEL[input.stage]}${gradeLabelOf(input.stage, input.grade)}`
  const subject = subjectLabel(input.subject)
  if (input.mode === 'custom') {
    const keyword = truncate(input.requirement.replace(/\s+/g, ' '), 24)
    return `自定义·${subject}·${keyword}`
  }
  return `${input.edition}·${stageGrade}${subject}${volumeLabel(input.volume)}`
}

function buildOutlinePrompt(input: NormalizedGenInput, reference?: { title: string; chapters: string[] }): string {
  const stageGrade = `${EDU_STAGE_LABEL[input.stage]}${gradeLabelOf(input.stage, input.grade)}`
  const subject = subjectLabel(input.subject)
  const lines: string[] = []

  if (input.mode === 'custom') {
    lines.push(
      `学习者想学：${truncate(input.requirement, 600)}`,
      '',
      `请据此设计一份可直接使用的教学大纲（学段：${stageGrade}，科目：${subject}）。`,
      '',
      '要求：',
      `1. 单元数量 ${input.chapterCount} 个${input.weeks ? `，按 ${input.weeks} 周内学完来安排节奏（先基础后进阶）` : ''}，按学习顺序排列，单元标题体现主题；`,
      '2. 每个单元 3~6 个知识点，知识点名称 2~16 字，是能独立出题的最小知识单元；',
      '3. 每个知识点给一句 40~120 字的说明，写清含义、关键规则或典型题型；',
      '4. 第 1 个单元要覆盖入门必需的前置知识；如果需求里提到薄弱点或考试目标，要优先安排对应单元；',
      '5. 全部使用简体中文；语言学科的知识点可用「单词/句型/术语 + 中文解释」的形式。'
    )
  } else {
    lines.push(
      `请为「${input.edition} ${stageGrade}${subject}${volumeLabel(input.volume)}」编写一份教材教学大纲。`,
      '',
      '要求：',
      `1. 单元数量 ${input.chapterCount} 个，按教材实际编排顺序排列，单元标题体现主题（如「第一单元 认识图形」）；`,
      '2. 每个单元 3~6 个知识点，知识点名称 2~16 字，是能独立出题的最小知识单元；',
      '3. 每个知识点给一句 40~120 字的说明，写清含义、关键规则或典型题型；',
      `4. 内容必须符合国内${EDU_STAGE_LABEL[input.stage]}${gradeLabelOf(input.stage, input.grade)}的课程标准难度，不要超纲；`,
      '5. 全部使用简体中文；语言学科的知识点可用「单词/句型/术语 + 中文解释」的形式。'
    )
  }

  if (input.weeks) lines.push(`6. 建议按 ${input.weeks} 周推进，单元之间难度递进要平滑。`)

  if (reference && reference.chapters.length > 0) {
    lines.push(
      '',
      `参照结构：下面是一本已有教材《${reference.title}》的单元结构。请**参照它的单元数量、命名风格与能力递进顺序**来安排单元，` +
        '但内容要针对本次的学段/科目/需求重新设计，不要照搬原标题里的具体内容：',
      ...reference.chapters.slice(0, 20).map((t, i) => `${i + 1}. ${t}`)
    )
  }

  lines.push(
    '',
    '输出 JSON 结构：',
    '{"title":"教材名称","summary":"一句话说明这本教材的学习重点","chapters":[{"title":"第一单元 ……","summary":"本单元学习目标","knowledgePoints":[{"name":"知识点名称","description":"知识点说明"}]}]}'
  )
  return lines.join('\n')
}

function buildContentPrompt(input: {
  stage: string
  grade: number
  subject: Subject
  mode: TextbookGenMode
  edition: string
  volume: TextbookGenVolume
  depth: TextbookGenDepth
  chapterTitle: string
  chapterSummary: string
  kps: { name: string; description: string }[]
}): string {
  const stageGrade = `${EDU_STAGE_LABEL[normalizeStage(input.stage)]}${gradeLabelOf(input.stage, input.grade)}`
  const subject = subjectLabel(input.subject)
  const book =
    input.mode === 'custom'
      ? `${stageGrade}${subject}（按学习需求生成的教材）`
      : `${input.edition} ${stageGrade}${subject}${volumeLabel(input.volume)}`
  const deep = input.depth === 'deep'
  const kpLines = input.kps.map((k, i) => `${i + 1}. ${k.name}（${k.description || '暂无说明'}）`).join('\n')
  return [
    `教材：${book}`,
    `单元：${input.chapterTitle}${input.chapterSummary ? `（${input.chapterSummary}）` : ''}`,
    '',
    `请为下面每个知识点编写${deep ? '200~420' : '120~260'}字的详细教学内容，用于老师讲解和学习者自学：`,
    deep
      ? '结构建议：定义或规则 → 一个典型例子 → 一个变式或易错反例 → 适用条件/与其他知识的联系。'
      : '结构建议：定义或规则 → 一个贴近实际的例子 → 学习者常见错误提示。',
    '只讲解下面列出的知识点，名称必须与给定名称完全一致，不要新增或改名。',
    '',
    kpLines,
    '',
    '输出 JSON 结构：',
    '{"knowledgePoints":[{"name":"知识点名称（与上面完全一致）","content":"详细教学内容"}]}'
  ].join('\n')
}

function normalizeText(input: string, max: number): string {
  return truncate(
    input
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    max
  )
}

/**
 * 智能生成教材：管理员选年级 / 科目 / 版本 / 册次 → 模型产出教学大纲 → 写入教材库 → 后台逐单元补充详细教学内容。
 * 生成后的教材与上传教材走同一套章节、知识点、文本块结构，因此可以直接用于出题与练习。
 */
export class TextbookGenService {
  constructor(private readonly deps: TextbookGenDeps) {}

  registerQueueHandler(): void {
    this.deps.queue.register('expand_textbook', (job, ctx) => this.runExpandJob(job, ctx))
  }

  /* ------------------------------- 第一步：大纲 ------------------------------- */

  async generateOutline(rawInput: TextbookGenInput): Promise<TextbookOutlineDTO> {
    if (!this.deps.models.isAvailable()) {
      throw new AppError('MODEL_UNAVAILABLE', '自动生成教材需要先配置 AI 模型：请到「模型配置」填写可用的模型服务后再试')
    }
    const input = normalizeGenInput(rawInput)
    const warnings: string[] = []
    const reference = this.loadReferenceStructure(input.referenceTextbookId, warnings, input)
    let text = ''
    try {
      const res = await this.deps.models.chat('textbook_generate_outline', {
        messages: [
          { role: 'system', content: input.mode === 'custom' ? OUTLINE_CUSTOM_SYSTEM : OUTLINE_SYSTEM },
          { role: 'user', content: buildOutlinePrompt(input, reference) }
        ],
        temperature: 0.4,
        maxTokens: 6000,
        timeoutMs: 120000,
        json: true
      })
      text = res.text
    } catch (err) {
      throw new AppError('MODEL_FAILED', `模型调用失败：${friendlyModelError(err)}`)
    }

    const parsed = extractJson(text)
    if (!parsed) throw new AppError('MODEL_BAD_OUTPUT', '模型没有返回合法 JSON，请重试一次')
    const validated = validateWithSchema<TextbookOutlineResponse>(TextbookOutlineResponseSchema, parsed)
    if (!validated.ok) {
      throw new AppError('MODEL_BAD_OUTPUT', `模型输出不符合大纲格式：${formatValidationErrors(validated.errors)}`)
    }

    const chapters: GeneratedChapterDraft[] = []
    const seenKp = new Set<string>()
    for (const ch of validated.value.chapters) {
      const title = normalizeText(ch.title, 60)
      if (!title) continue
      const kps: { name: string; description: string }[] = []
      for (const kp of ch.knowledgePoints) {
        const name = normalizeText(kp.name, 40)
        if (!name || seenKp.has(name)) continue
        seenKp.add(name)
        kps.push({ name, description: normalizeText(kp.description ?? '', 600) })
      }
      if (kps.length === 0) continue
      chapters.push({ title, summary: normalizeText(ch.summary ?? '', 400), kps })
    }

    if (chapters.length < 2) {
      throw new AppError('MODEL_BAD_OUTPUT', '模型给出的单元太少，无法组成一本教材，请重新生成')
    }
    if (chapters.length < (input.chapterCount ?? 8)) {
      warnings.push(`模型只给出了 ${chapters.length} 个单元（期望 ${input.chapterCount ?? 8} 个），可以重新生成或直接使用`)
    }

    const canonical = canonicalTitle(input)
    const modelTitle = normalizeText(validated.value.title, 80)
    const summary = normalizeText(validated.value.summary, 600)
    if (modelTitle && input.mode === 'edition' && !modelTitle.includes(input.edition)) {
      warnings.push(`模型建议的教材名是「${modelTitle}」，本软件按「${canonical}」保存，方便在教材库里区分版本`)
    }

    return {
      title: canonical,
      summary,
      chapters,
      modelUsed: this.deps.models.getDefaultRow()?.text_model ?? null,
      warnings
    }
  }

  /* ------------------------------ 第二步：写入教材 ----------------------------- */

  create(rawInput: TextbookGenCreateInput): TextbookGenResultDTO {
    const input = normalizeGenInput(rawInput)
    const fingerprint =
      input.mode === 'edition'
        ? `edition:${input.edition}|${input.volume}`
        : `custom:${input.requirement}`
    const hash = createHash('sha256')
      .update(`ai|${input.mode}|${input.stage}|${input.grade}|${input.subject}|${fingerprint}`)
      .digest('hex')
    const existing = this.deps.textbooks.findByHash(hash)
    if (existing && !existing.deleted_at) {
      throw new AppError(
        'DUPLICATE',
        input.mode === 'edition'
          ? '这个版本的教材已经生成过了，可在教材库里直接查看；想重新生成请先删除旧的那本'
          : '相同需求的教材已经生成过了，可在教材库里直接查看；想重新生成请先删除旧的那本'
      )
    }

    const now = nowIso()
    const textbookId = existing?.deleted_at ? existing.id : uid()
    const title = normalizeText(input.outline.title, 80) || canonicalTitle(input)
    const chaptersDraft = input.outline.chapters.slice(0, 20)

    const chapterRows: ChapterRow[] = []
    const kpRows: KpRow[] = []
    const chunkRows: ChunkRow[] = []
    let paragraph = 0

    chaptersDraft.forEach((ch, ci) => {
      const chapterId = uid()
      chapterRows.push({
        id: chapterId,
        textbook_id: textbookId,
        parent_id: null,
        level: 1,
        order_index: ci,
        title: normalizeText(ch.title, 60) || `第 ${ci + 1} 单元`,
        page_start: ci + 1,
        page_end: ci + 1,
        paragraph_count: ch.kps.length,
        summary: normalizeText(ch.summary, 400) || null,
        created_at: now
      })
      for (const kp of ch.kps) {
        const kpId = uid()
        paragraph += 1
        const content = normalizeText(
          `${kp.name}：${kp.description}\n本知识点属于${ch.title}，学习目标：能用自己的话说清${kp.name}的含义并会做基础题。`,
          1200
        )
        kpRows.push({
          id: kpId,
          textbook_id: textbookId,
          chapter_id: chapterId,
          parent_id: null,
          name: normalizeText(kp.name, 40),
          description: normalizeText(kp.description, 600) || null,
          grade: input.grade,
          subject: input.subject,
          stage: input.stage,
          textbook_ref_json: JSON.stringify({
            page: ci + 1,
            paragraph,
            quote: truncate(content, 60),
            chapterTitle: ch.title
          }),
          origin: 'ai_generated',
          review_status: 'approved',
          order_index: kpRows.length,
          created_at: now
        })
        chunkRows.push({
          id: uid(),
          textbook_id: textbookId,
          chapter_id: chapterId,
          page: ci + 1,
          paragraph,
          content,
          kp_ids_json: JSON.stringify([kpId]),
          created_at: now
        })
      }
    })

    if (chapterRows.length === 0 || kpRows.length === 0) {
      throw new AppError('EMPTY_OUTLINE', '大纲里没有可用的单元或知识点，请重新生成大纲')
    }

    const analysis = {
      generatedAt: now,
      aiGenerated: true,
      mode: input.mode,
      stage: input.stage,
      grade: input.grade,
      subject: input.subject,
      edition: input.edition,
      volume: input.volume,
      requirement: input.requirement ?? null,
      depth: input.depth,
      weeks: input.weeks ?? null,
      referenceTextbookId: input.referenceTextbookId ?? null,
      summary: input.outline.summary,
      warnings: [] as string[],
      stats: {
        chapters: chapterRows.length,
        kps: kpRows.length,
        chunks: chunkRows.length,
        contentExpanded: false
      }
    }

    const row: Omit<TextbookRow, 'created_at' | 'updated_at'> = {
      id: textbookId,
      title,
      subject: input.subject,
      grade: input.grade,
      stage: input.stage,
      file_name: `${title}.ai`,
      file_path: '',
      file_hash: hash,
      file_type: 'ai',
      file_size: 0,
      page_count: chapterRows.length,
      parse_status: 'parsing',
      parse_error: null,
      analysis_status: 'running',
      analysis_json: JSON.stringify(analysis),
      current_version: existing?.deleted_at ? existing.current_version + 1 : 1,
      deleted_at: null
    }

    this.deps.db.tx(() => {
      if (existing?.deleted_at) {
        this.deps.textbooks.update(textbookId, {
          deleted_at: null,
          title,
          subject: input.subject,
          grade: input.grade,
          stage: input.stage
        })
      } else {
        this.deps.textbooks.insert(row)
      }
      this.deps.textbooks.replaceContent(textbookId, { chapters: chapterRows, kps: kpRows, chunks: chunkRows })
      this.deps.textbooks.update(textbookId, {
        title,
        parse_status: 'parsing',
        parse_error: null,
        analysis_status: 'running',
        analysis_json: JSON.stringify(analysis),
        deleted_at: null
      })
    })

    this.deps.logger?.info('textbook', 'ai textbook created', {
      textbookId,
      chapters: chapterRows.length,
      kps: kpRows.length
    })

    const jobId = this.enqueueExpand(textbookId)
    const saved = this.deps.textbooks.get(textbookId)
    return {
      textbook: saved ? this.toSummary(saved) : this.toSummary({ ...row, created_at: now, updated_at: now } as TextbookRow),
      jobId
    }
  }

  private enqueueExpand(textbookId: string): string | null {
    const key = `expand:${textbookId}`
    const existing = this.deps.jobs.getByIdempotencyKey(key)
    if (existing && ['pending', 'running', 'paused'].includes(existing.status)) return existing.id
    const { job } = this.deps.queue.enqueue({
      type: 'expand_textbook',
      payload: { textbookId },
      idempotencyKey: existing ? undefined : key,
      maxAttempts: 2
    })
    return job.id
  }

  /* ---------------------------- 第三步：后台补充讲解内容 ---------------------------- */

  private async runExpandJob(job: JobRow, ctx: JobContext): Promise<void> {
    const payload = safeJsonParse<{ textbookId?: string }>(job.payload_json, {})
    const textbookId = payload.textbookId ?? ''
    const tb = this.deps.textbooks.get(textbookId)
    if (!tb) throw new AppError('NOT_FOUND', '教材不存在')
    const analysis = safeJsonParse<Record<string, unknown>>(tb.analysis_json, {}) ?? {}
    const warnings: string[] = Array.isArray((analysis as { warnings?: string[] }).warnings)
      ? ((analysis as { warnings?: string[] }).warnings as string[])
      : []

    const finish = (extra: string[]): void => {
      const now = nowIso()
      const stats = {
        chapters: this.deps.textbooks.listChapters(textbookId).length,
        kps: this.deps.textbooks.listKps(textbookId).length,
        chunks: this.deps.textbooks.listChunks(textbookId).length,
        contentExpanded: extra.length === 0
      }
      this.deps.textbooks.update(textbookId, {
        parse_status: 'done',
        parse_error: null,
        analysis_status: 'done',
        analysis_json: JSON.stringify({
          ...analysis,
          generatedAt: now,
          warnings: [...warnings, ...extra],
          stats
        })
      })
    }

    const meta = analysis as {
      warnings?: string[]
      edition?: string
      volume?: string
      mode?: string
      stage?: string
      depth?: string
      requirement?: string | null
    }

    if (meta.depth === 'outline') {
      finish(['按「只出大纲」生成，未编写详细讲解；需要讲解时可在教材详情页点「重新生成讲解」'])
      ctx.progress(1, '已保存大纲')
      return
    }

    if (!this.deps.models.isAvailable()) {
      finish(['当前没有可用的 AI 模型，只生成了大纲级内容；配置模型后重新生成可得到详细讲解'])
      ctx.progress(1, '已保存大纲（未配置模型）')
      return
    }

    const chapters = this.deps.textbooks.listChapters(textbookId)
    const kps = this.deps.textbooks.listKps(textbookId)
    const kpsByChapter = new Map<string, KpRow[]>()
    for (const kp of kps) {
      const key = kp.chapter_id ?? ''
      const list = kpsByChapter.get(key) ?? []
      list.push(kp)
      kpsByChapter.set(key, list)
    }

    let paragraph = Math.max(0, ...this.deps.textbooks.listChunks(textbookId).map((c) => c.paragraph ?? 0))
    const failures: string[] = []

    for (let i = 0; i < chapters.length; i++) {
      ctx.checkCancelled()
      const chapter = chapters[i]
      const chapterKps = kpsByChapter.get(chapter.id) ?? []
      if (chapterKps.length === 0) continue
      ctx.progress(0.05 + (i / Math.max(1, chapters.length)) * 0.9, `正在编写「${chapter.title}」的讲解`)

      const prompt = buildContentPrompt({
        stage: tb.stage ?? meta.stage ?? 'primary',
        grade: tb.grade,
        subject: tb.subject as Subject,
        mode: meta.mode === 'custom' ? 'custom' : 'edition',
        edition: meta.edition ?? '',
        volume: meta.volume === 'lower' ? 'lower' : 'upper',
        depth: meta.depth === 'deep' ? 'deep' : 'standard',
        chapterTitle: chapter.title,
        chapterSummary: chapter.summary ?? '',
        kps: chapterKps.map((k) => ({ name: k.name, description: k.description ?? '' }))
      })

      try {
        const res = await this.deps.models.chat('textbook_generate_content', {
          messages: [
            { role: 'system', content: CONTENT_SYSTEM },
            { role: 'user', content: prompt }
          ],
          temperature: 0.5,
          maxTokens: 3200,
          timeoutMs: 120000,
          json: true
        })
        const parsed = extractJson(res.text)
        const validated = parsed
          ? validateWithSchema<TextbookChapterContent>(TextbookChapterContentSchema, parsed)
          : null
        if (!validated || !validated.ok) {
          failures.push(`「${chapter.title}」讲解格式不合规，已保留大纲版内容`)
          continue
        }
        const byName = new Map<string, string>()
        for (const item of validated.value.knowledgePoints) {
          byName.set(normalizeText(item.name, 40), normalizeText(item.content, 1500))
        }

        const now = nowIso()
        const newChunks: ChunkRow[] = []
        const updates: { id: string; content: string; paragraph: number }[] = []
        for (const kp of chapterKps) {
          const content = byName.get(kp.name)
          if (!content) continue
          paragraph += 1
          newChunks.push({
            id: uid(),
            textbook_id: textbookId,
            chapter_id: chapter.id,
            page: chapter.order_index + 1,
            paragraph,
            content,
            kp_ids_json: JSON.stringify([kp.id]),
            created_at: now
          })
          updates.push({ id: kp.id, content, paragraph })
        }
        if (newChunks.length === 0) {
          failures.push(`「${chapter.title}」没有匹配到任何知识点讲解，已保留大纲版内容`)
          continue
        }
        this.deps.db.tx(() => {
          this.deps.textbooks.deleteChapterChunks(textbookId, chapter.id)
          this.deps.textbooks.insertChunks(newChunks)
          for (const u of updates) {
            this.deps.textbooks.updateKp(u.id, {
              textbook_ref_json: JSON.stringify({
                page: chapter.order_index + 1,
                paragraph: u.paragraph,
                quote: truncate(u.content, 60),
                chapterTitle: chapter.title
              })
            })
          }
        })
      } catch (err) {
        failures.push(`「${chapter.title}」生成失败：${friendlyModelError(err)}`)
      }
    }

    ctx.progress(0.98, '整理教材内容')
    finish(failures)
    ctx.progress(1, failures.length > 0 ? `已完成，${failures.length} 个单元保留了大纲内容` : '教材生成完成')
  }

  /* --------------------------------- 工具 --------------------------------- */

  /** 取已有教材的单元结构，作为大纲生成的「参照结构」（只取标题，不取内容） */
  private loadReferenceStructure(
    referenceTextbookId: string | undefined,
    warnings: string[],
    input: NormalizedGenInput
  ): { title: string; chapters: string[] } | undefined {
    const id = (referenceTextbookId ?? '').trim()
    if (!id) return undefined
    const row = this.deps.textbooks.get(id)
    if (!row || row.deleted_at) {
      warnings.push('没找到要参照的那本教材，已改为不参照结构生成')
      return undefined
    }
    if (row.id && input.stage && row.stage && normalizeStage(row.stage) !== input.stage) {
      warnings.push(`参照教材《${row.title}》属于${EDU_STAGE_LABEL[normalizeStage(row.stage)]}，本次生成按${EDU_STAGE_LABEL[input.stage]}调整难度`)
    }
    const chapters = this.deps.textbooks.listChapters(id).map((c) => c.title)
    if (chapters.length === 0) {
      warnings.push('参照教材还没有单元结构，已改为不参照结构生成')
      return undefined
    }
    return { title: row.title, chapters }
  }

  private toSummary(row: TextbookRow): TextbookSummary {
    const c = this.deps.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM chapter WHERE textbook_id = ?', row.id)
    const k = this.deps.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM knowledge_point WHERE textbook_id = ?', row.id)
    return {
      id: row.id,
      title: row.title,
      subject: row.subject as Subject,
      grade: row.grade,
      stage: row.stage ?? 'primary',
      fileName: row.file_name,
      fileType: row.file_type as never,
      fileSize: row.file_size,
      pageCount: row.page_count,
      parseStatus: row.parse_status as never,
      parseError: row.parse_error,
      analysisStatus: row.analysis_status,
      currentVersion: row.current_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      chapterCount: Number(c?.c ?? 0),
      kpCount: Number(k?.c ?? 0)
    }
  }
}

/** 供测试与调用方判断模型是否可用时的统一错误 */
export function assertModelReady(models: ModelService): void {
  if (!models.isAvailable()) throw new ModelError('no_config', '尚未配置可用的模型服务')
}
