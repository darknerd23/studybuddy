import type { Subject } from '@shared/enums'
import { normalizeForCompare, truncate } from '../util/helpers'
import type { ParseOutput, RawChapter, RawParagraph } from './types'

/* ------------------------------ 标题启发式识别 ------------------------------ */

const SENTENCE_END = /[。！？；，、,.!?;]$/

export function detectHeading(raw: string): { level: number } | null {
  const t = raw.trim().replace(/\s+/g, ' ')
  if (!t || t.length > 36) return null
  if (/[。！？!?]/.test(t)) return null
  if (/^第[一二三四五六七八九十百零〇\d]+[章编部篇]/.test(t)) return { level: 1 }
  if (/^第[一二三四五六七八九十百零〇\d]+单元/.test(t)) return { level: 1 }
  if (/^(Chapter|Unit|Lesson)\s+[\dIVXLC]+/i.test(t)) return { level: 1 }
  if (/^第[一二三四五六七八九十百零〇\d]+[节讲]/.test(t)) return { level: 2 }
  if (/^(专题|总复习|整理与复习|综合实践|数学广角|口语交际|语文园地|拓展阅读|复习课)/.test(t) && t.length <= 20) {
    return { level: 1 }
  }
  if (SENTENCE_END.test(t)) return null
  if (/^\d{1,2}\.\d{1,2}\.\d{1,2}(\s|[^\d.])/.test(t)) return { level: 3 }
  if (/^\d{1,2}\.\d{1,2}(\s|[^\d.])/.test(t) && !/[=+\-*/×÷]/.test(t)) return { level: 2 }
  if (/^[一二三四五六七八九十]+[、.．]/.test(t) && t.length <= 24) return { level: 2 }
  if (/^[（(][一二三四五六七八九十]+[）)]/.test(t) && t.length <= 24) return { level: 3 }
  return null
}

/** 去掉标题前的编号（第一章 / 一、 / 1.2 / 【】 等） */
export function stripHeadingNumber(title: string): string {
  return title
    .replace(/^第[一二三四五六七八九十百零〇\d]+(?:章|单元|节|课|讲|篇|编|部)\s*/, '')
    .replace(/^[一二三四五六七八九十]+[、.．]\s*/, '')
    .replace(/^\d{1,2}(\.\d{1,2}){0,2}[\s、.．]*/, '')
    .replace(/^[（(][一二三四五六七八九十]+[）)]\s*/, '')
    .replace(/^【(.+)】$/, '$1')
    .trim()
}

/* --------------------------- 线性文本 → 章节结构 --------------------------- */

/**
 * 把按阅读顺序排列的文本单元（段落）按标题规则切分成章节。
 * 没有识别到任何标题时，整册作为一章“正文”。
 */
export function assembleLinear(units: { page: number | null; text: string; headingLevel?: number }[]): ParseOutput {
  const pagesMap = new Map<number, string[]>()
  const chapters: RawChapter[] = []
  let current: RawChapter | null = null
  let leading: RawChapter | null = null

  for (const unit of units) {
    const text = unit.text.replace(/[ \t\u3000]+/g, ' ').trim()
    if (!text) continue
    if (unit.page != null) {
      const arr = pagesMap.get(unit.page) ?? []
      arr.push(text)
      pagesMap.set(unit.page, arr)
    }
    // 解析器显式给出的标题（如 Word 的 Heading 样式、PPT 标题占位符）优先于启发式规则
    const heading = unit.headingLevel ? { level: unit.headingLevel } : detectHeading(text)
    if (heading) {
      current = {
        title: text,
        level: heading.level,
        pageStart: unit.page,
        pageEnd: unit.page,
        paragraphs: []
      }
      chapters.push(current)
      continue
    }
    if (!current) {
      if (!leading) {
        leading = { title: '前言', level: 1, pageStart: unit.page, pageEnd: unit.page, paragraphs: [] }
        chapters.push(leading)
      }
      current = leading
    }
    current.paragraphs.push({ page: unit.page, text })
    if (unit.page != null) current.pageEnd = unit.page
  }

  if (chapters.length === 1 && chapters[0].title === '前言') chapters[0].title = '正文'

  const pages = [...pagesMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, lines]) => ({ page, text: lines.join('\n') }))

  return { pages, chapters, warnings: [], usedOcr: false }
}

/* ---------------------------- 章节树与段落编号 ---------------------------- */

export interface BuiltParagraph {
  index: number
  page: number | null
  text: string
}

export interface BuiltChapter {
  key: string
  parentKey: string | null
  level: number
  orderIndex: number
  title: string
  pageStart: number | null
  pageEnd: number | null
  paragraphs: BuiltParagraph[]
}

export interface BuiltDoc {
  chapters: BuiltChapter[]
  paragraphCount: number
}

export function buildDoc(output: ParseOutput): BuiltDoc {
  const chapters: BuiltChapter[] = []
  const stack: BuiltChapter[] = []
  let paragraphIndex = 0

  output.chapters.forEach((raw, i) => {
    const level = Math.max(1, Math.min(4, raw.level || 1))
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
    const chapter: BuiltChapter = {
      key: `c${i}`,
      parentKey: stack.length > 0 ? stack[stack.length - 1].key : null,
      level,
      orderIndex: i,
      title: raw.title.trim() || `第 ${i + 1} 部分`,
      pageStart: raw.pageStart,
      pageEnd: raw.pageEnd,
      paragraphs: []
    }
    for (const p of raw.paragraphs) {
      const text = p.text.replace(/\s+/g, ' ').trim()
      if (!text) continue
      chapter.paragraphs.push({ index: ++paragraphIndex, page: p.page, text })
    }
    const pages = chapter.paragraphs.map((p) => p.page).filter((x): x is number => x != null)
    if (pages.length > 0) {
      const min = Math.min(...pages)
      const max = Math.max(...pages)
      if (chapter.pageStart == null) chapter.pageStart = min
      if (chapter.pageEnd == null) chapter.pageEnd = max
    }
    chapters.push(chapter)
    stack.push(chapter)
  })

  return { chapters, paragraphCount: paragraphIndex }
}

/* -------------------------------- 文本分块 -------------------------------- */

export interface BuiltChunk {
  chapterKey: string
  page: number | null
  paragraph: number
  paragraphEnd: number
  content: string
}

export function buildChunks(doc: BuiltDoc, maxLen = 280): BuiltChunk[] {
  const chunks: BuiltChunk[] = []
  for (const chapter of doc.chapters) {
    let buffer: BuiltParagraph[] = []
    let bufferLen = 0
    const flush = (): void => {
      if (buffer.length === 0) return
      chunks.push({
        chapterKey: chapter.key,
        page: buffer[0].page,
        paragraph: buffer[0].index,
        paragraphEnd: buffer[buffer.length - 1].index,
        content: buffer.map((p) => p.text).join('\n')
      })
      buffer = []
      bufferLen = 0
    }
    for (const p of chapter.paragraphs) {
      if (bufferLen > 0 && bufferLen + p.text.length > maxLen) flush()
      buffer.push(p)
      bufferLen += p.text.length
    }
    flush()
  }
  return chunks
}

/* ---------------------------- 规则版知识点提取 ---------------------------- */

export interface ExtractedKp {
  name: string
  description: string | null
  chapterKey: string | null
  chapterTitle: string | null
  page: number | null
  paragraph: number | null
  quote: string | null
  origin: 'textbook' | 'ai_inferred'
}

const INVALID_NAME_START = /^(这|那|它|他|她|其|此|该|我们|你们|他们|她们|它们|大家|一个|一种|这个|那个)/

function cleanKpName(raw: string): string | null {
  const name = raw
    .replace(/^[“”"'‘’《》\s]+/, '')
    .replace(/[“”"'‘’《》\s]+$/, '')
    .replace(/^【|】$/g, '')
    .trim()
  if (name.length < 2 || name.length > 18) return null
  if (!/^[\u4e00-\u9fa5A-Za-z0-9·+\-（）()]+$/.test(name)) return null
  if (INVALID_NAME_START.test(name)) return null
  return name
}

export function extractRuleKps(doc: BuiltDoc, max = 150): ExtractedKp[] {
  const out: ExtractedKp[] = []
  const seen = new Set<string>()
  const add = (kp: ExtractedKp): void => {
    if (out.length >= max) return
    const key = `${kp.chapterKey ?? ''}|${normalizeForCompare(kp.name)}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(kp)
  }

  for (const chapter of doc.chapters) {
    // 1) 二级及以下小节标题本身就是知识点候选
    if (chapter.level >= 2) {
      const name = cleanKpName(stripHeadingNumber(chapter.title))
      if (name) {
        add({
          name,
          description: null,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
          page: chapter.pageStart,
          paragraph: chapter.paragraphs[0]?.index ?? null,
          quote: chapter.title,
          origin: 'textbook'
        })
      }
    }
    // 2) 定义句：“X 是指 / 叫做 / 称为 / 定义为 …”“【X】…”
    for (const p of chapter.paragraphs) {
      const sentences = p.text.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean)
      for (const sentence of sentences) {
        let name: string | null = null
        const defMatch = /^(.{2,16}?)(?:是指|叫做|称为|定义为)[：:，,]?(.+)$/.exec(sentence)
        if (defMatch) name = cleanKpName(defMatch[1])
        if (!name) {
          const bracket = /^【(.{2,16})】[：:]?(.*)$/.exec(sentence)
          if (bracket) name = cleanKpName(bracket[1])
        }
        if (name) {
          add({
            name,
            description: truncate(sentence, 160),
            chapterKey: chapter.key,
            chapterTitle: chapter.title,
            page: p.page,
            paragraph: p.index,
            quote: truncate(sentence, 120),
            origin: 'textbook'
          })
        }
      }
    }
  }

  // 3) 兜底：没有提取到任何知识点时，用章节标题作为知识点（跳过“正文/前言”这类占位标题）
  if (out.length === 0) {
    const genericTitles = new Set(['正文', '前言'])
    for (const chapter of doc.chapters) {
      if (genericTitles.has(chapter.title.trim())) continue
      const name = cleanKpName(stripHeadingNumber(chapter.title)) ?? cleanKpName(chapter.title)
      if (name) {
        add({
          name,
          description: null,
          chapterKey: chapter.key,
          chapterTitle: chapter.title,
          page: chapter.pageStart,
          paragraph: chapter.paragraphs[0]?.index ?? null,
          quote: chapter.title,
          origin: 'textbook'
        })
      }
    }
  }
  if (out.length === 0 && doc.chapters.length > 0) {
    const chapter = doc.chapters[0]
    out.push({
      name: '本册内容',
      description: null,
      chapterKey: chapter.key,
      chapterTitle: chapter.title,
      page: chapter.pageStart,
      paragraph: chapter.paragraphs[0]?.index ?? null,
      quote: chapter.title,
      origin: 'textbook'
    })
  }
  return out
}

/** 给每个文本块关联知识点下标（用于后续 RAG 检索按知识点过滤） */
export function linkKpsToChunks(kps: ExtractedKp[], chunks: BuiltChunk[]): number[][] {
  const linked: number[][] = chunks.map(() => [])
  const firstChunkOfChapter = new Map<string, number>()
  chunks.forEach((chunk, idx) => {
    if (!firstChunkOfChapter.has(chunk.chapterKey)) firstChunkOfChapter.set(chunk.chapterKey, idx)
  })
  kps.forEach((kp, kpIdx) => {
    if (!kp.chapterKey) return
    if (kp.paragraph == null) {
      const first = firstChunkOfChapter.get(kp.chapterKey)
      if (first !== undefined) linked[first].push(kpIdx)
      return
    }
    chunks.forEach((chunk, chunkIdx) => {
      if (chunk.chapterKey !== kp.chapterKey) return
      if (kp.paragraph! >= chunk.paragraph && kp.paragraph! <= chunk.paragraphEnd) linked[chunkIdx].push(kpIdx)
    })
  })
  return linked
}

/* ------------------------------ 学科/年级猜测 ------------------------------ */

export function guessMeta(title: string, fileName: string): { subject: Subject | null; grade: number | null } {
  const text = `${title} ${fileName}`
  let grade: number | null = null
  const cn = /([一二三四五六])年级/.exec(text)
  if (cn) grade = '一二三四五六'.indexOf(cn[1]) + 1
  if (grade == null) {
    const num = /(?:^|[^\d])([1-6])\s*年级/.exec(text)
    if (num) grade = Number(num[1])
  }
  let subject: Subject | null = null
  if (/数学/.test(text)) subject = 'math'
  else if (/语文/.test(text)) subject = 'chinese'
  else if (/英语|english/i.test(text)) subject = 'english'
  else if (/科学/.test(text)) subject = 'science'
  return { subject, grade }
}