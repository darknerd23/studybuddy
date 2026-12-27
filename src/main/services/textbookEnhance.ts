import type { KpEnhanceResponse } from '@shared/schemas'
import { KpEnhanceResponseSchema } from '@shared/schemas'
import { friendlyModelError, type ModelService } from '../ai/modelService'
import { extractJson, formatValidationErrors, validateWithSchema } from '../ai/validator'
import { ModelError } from '../util/errors'
import { normalizeForCompare, truncate } from '../util/helpers'
import type { BuiltDoc, ExtractedKp } from '../parsers/structure'

export interface EnhanceResult {
  summary: string | null
  kps: ExtractedKp[]
}

const MAX_EXCERPT_CHARS = 4500

function buildExcerpt(doc: BuiltDoc): string {
  const parts: string[] = []
  let budget = MAX_EXCERPT_CHARS
  for (const chapter of doc.chapters) {
    const header = `\n【章节】${chapter.title}`
    if (budget - header.length < 120) break
    parts.push(header)
    budget -= header.length
    let used = 0
    for (const p of chapter.paragraphs) {
      if (used >= 6 || budget <= 40) break
      const line = `[${p.index}] ${truncate(p.text, 140)}`
      parts.push(line)
      budget -= line.length
      used++
    }
  }
  return parts.join('\n')
}

const SYSTEM_PROMPT =
  '你是一名严谨的小学教研员，负责从教材文本中提取知识点，供管理员审核。' +
  '你只能依据给定文本，不得编造；quote 必须是文本中逐字出现的连续片段（不要改动字词），chapterTitle 必须来自给定章节标题。' +
  '严格只输出 JSON，不要输出任何解释。'

/**
 * 可选：用模型增强教材分析（补充知识点与摘要）。
 * 所有模型输出必须通过 JSON Schema 校验，且引用必须能在原文中逐字核对；不满足则视为失败，由调用方降级到规则结果。
 */
export async function enhanceWithModel(
  modelService: ModelService,
  input: { title: string; doc: BuiltDoc },
  opts: { signal?: AbortSignal } = {}
): Promise<EnhanceResult> {
  const excerpt = buildExcerpt(input.doc)
  if (!excerpt.trim()) throw new ModelError('invalid_output', '教材文本过少，无法进行 AI 分析')

  const userPrompt = [
    `教材标题：${input.title}`,
    `请从下面的教材片段中提取 5~20 个核心知识点，并给出一句话摘要。`,
    '输出 JSON 结构：{"summary": "一句话摘要", "knowledgePoints": [{"name": "知识点名称(2~24字)", "description": "简要说明(不超过200字)", "chapterTitle": "所属章节标题(必须与给定章节一致)", "quote": "原文中的连续片段"}]}',
    '',
    '教材片段：',
    excerpt
  ].join('\n')

  let text = ''
  try {
    const res = await modelService.chat('textbook_analysis', {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.1,
      maxTokens: 1800,
      timeoutMs: 45000,
      json: true,
      signal: opts.signal
    })
    text = res.text
  } catch (err) {
    throw new ModelError('network', friendlyModelError(err))
  }

  const parsed = extractJson(text)
  if (!parsed) throw new ModelError('invalid_output', '模型输出不是合法 JSON')
  const validated = validateWithSchema<KpEnhanceResponse>(KpEnhanceResponseSchema, parsed)
  if (!validated.ok) {
    throw new ModelError('invalid_output', `模型输出未通过校验：${formatValidationErrors(validated.errors)}`)
  }

  // 逐条核对引用：quote 必须能在某一章节的段落中逐字找到
  const kps: ExtractedKp[] = []
  for (const item of validated.value.knowledgePoints) {
    const quoteNorm = normalizeForCompare(item.quote)
    if (!quoteNorm) continue
    let matched: { chapterKey: string; chapterTitle: string; page: number | null; paragraph: number; text: string } | null = null
    for (const chapter of input.doc.chapters) {
      for (const p of chapter.paragraphs) {
        if (normalizeForCompare(p.text).includes(quoteNorm)) {
          matched = {
            chapterKey: chapter.key,
            chapterTitle: chapter.title,
            page: p.page,
            paragraph: p.index,
            text: p.text
          }
          break
        }
      }
      if (matched) break
    }
    if (!matched) continue
    kps.push({
      name: item.name.trim(),
      description: item.description.trim() || null,
      chapterKey: matched.chapterKey,
      chapterTitle: matched.chapterTitle,
      page: matched.page,
      paragraph: matched.paragraph,
      quote: truncate(item.quote.trim(), 120),
      origin: 'ai_inferred'
    })
  }

  if (kps.length === 0) {
    throw new ModelError('invalid_output', '模型给出的知识点无法在教材原文中核对到出处')
  }

  return { summary: validated.value.summary.trim() || null, kps }
}