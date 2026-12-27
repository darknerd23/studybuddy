import { readFile } from 'node:fs/promises'
import { ParseError } from '../util/errors'
import { assembleLinear, detectHeading } from './structure'
import type { ParseOutput, RawChapter } from './types'

interface OutlineEntry {
  title: string
  level: number
  page: number
}

async function resolveOutline(pdfjs: any, doc: any): Promise<OutlineEntry[]> {
  const outline = await doc.getOutline()
  if (!Array.isArray(outline) || outline.length === 0) return []
  const out: OutlineEntry[] = []

  const visit = async (items: any[], level: number): Promise<void> => {
    for (const item of items) {
      const title = String(item?.title ?? '').trim()
      if (title) {
        try {
          const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest
          let pageNo: number | null = null
          if (Array.isArray(dest) && dest.length > 0) {
            const first = dest[0]
            if (typeof first === 'number') {
              pageNo = first + 1
            } else if (first && typeof first === 'object') {
              const idx = await doc.getPageIndex(first)
              pageNo = idx + 1
            }
          }
          if (pageNo != null) out.push({ title, level: Math.min(4, level), page: pageNo })
        } catch {
          // 单个书签解析失败不影响整体
        }
      }
      if (Array.isArray(item.items) && item.items.length > 0) await visit(item.items, level + 1)
    }
  }

  await visit(outline, 1)
  // pdfjs 的 getPageIndex 依赖名称树，某些 PDF 会返回乱序，这里按页码稳定排序
  out.sort((a, b) => a.page - b.page)
  return out
}

function chaptersFromOutline(entries: OutlineEntry[], pages: { page: number; text: string }[], totalPages: number): RawChapter[] {
  const chapters: RawChapter[] = []
  const pageLines = new Map<number, string[]>()
  for (const p of pages) pageLines.set(p.page, p.text.split('\n').map((l) => l.trim()).filter(Boolean))

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const nextStart = i + 1 < entries.length ? entries[i + 1].page : totalPages + 1
    const pageEnd = Math.max(entry.page, nextStart - 1)
    const paragraphs: { page: number | null; text: string }[] = []
    for (let p = entry.page; p <= pageEnd; p++) {
      for (const line of pageLines.get(p) ?? []) {
        if (p === entry.page && line === entry.title) continue
        paragraphs.push({ page: p, text: line })
      }
    }
    chapters.push({ title: entry.title, level: entry.level, pageStart: entry.page, pageEnd, paragraphs })
  }
  return chapters
}

/** 解析 PDF 文本层（扫描件 PDF 会给出明确提示，引导改用图片上传走 OCR） */
export async function parsePdf(filePath: string): Promise<ParseOutput> {
  const modulePath = 'pdfjs-dist/legacy/build/pdf.mjs'
  const pdfjs: any = await import(modulePath)
  const data = new Uint8Array(await readFile(filePath))

  let doc: any
  try {
    doc = await pdfjs.getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0
    }).promise
  } catch {
    throw new ParseError('PDF_PARSE_FAILED', '无法读取这份 PDF，文件可能已损坏或设置了密码')
  }

  try {
    const numPages: number = doc.numPages
    const pages: { page: number; text: string }[] = []
    const units: { page: number | null; text: string }[] = []
    let totalChars = 0

    for (let i = 1; i <= numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const lines: string[] = []
      let current = ''
      let lastY: number | null = null
      const pushLine = (): void => {
        lines.push(current)
        current = ''
      }
      for (const item of content.items as any[]) {
        if (typeof item.str !== 'string') continue
        const y = Array.isArray(item.transform) ? Number(item.transform[5]) : null
        // 同一行内的文本块 y 坐标接近；y 变化说明换行（部分 PDF 不提供 hasEOL）
        if (lastY !== null && y !== null && Number.isFinite(y) && Math.abs(y - lastY) > 2 && current.trim()) {
          pushLine()
        }
        current += item.str
        if (item.hasEOL) {
          pushLine()
          lastY = null
        } else if (y !== null && Number.isFinite(y)) {
          lastY = y
        }
      }
      if (current.trim()) lines.push(current)

      const paragraphs: string[] = []
      let buffer = ''
      const flush = (): void => {
        const text = buffer.trim()
        if (text) paragraphs.push(text)
        buffer = ''
      }
      for (const rawLine of lines) {
        const line = rawLine.replace(/\s+/g, ' ').trim()
        if (!line) {
          flush()
          continue
        }
        // 标题行单独成段，避免与正文粘连
        if (buffer && (detectHeading(line) || detectHeading(buffer))) flush()
        if (buffer && /[A-Za-z0-9]$/.test(buffer) && /^[A-Za-z0-9]/.test(line)) buffer += ' '
        buffer += line
        if (buffer.length >= 80 || /[。！？!?]$/.test(line)) flush()
      }
      flush()

      const pageText = paragraphs.join('\n')
      pages.push({ page: i, text: pageText })
      totalChars += pageText.replace(/\s/g, '').length
      for (const text of paragraphs) units.push({ page: i, text })
      try {
        page.cleanup()
      } catch {
        // 忽略清理异常
      }
    }

    if (totalChars < Math.max(20, numPages * 8)) {
      throw new ParseError(
        'SCANNED_PDF',
        '这份 PDF 没有可提取的文字层（可能是扫描件或纯图片）。请把内容导出为图片后上传，系统会用文字识别处理。'
      )
    }

    let outline: OutlineEntry[] = []
    try {
      outline = await resolveOutline(pdfjs, doc)
    } catch {
      outline = []
    }
    if (outline.length > 0) {
      return {
        pages,
        chapters: chaptersFromOutline(outline, pages, numPages),
        warnings: [],
        usedOcr: false
      }
    }
    return assembleLinear(units)
  } finally {
    try {
      await doc.destroy()
    } catch {
      // 忽略销毁异常
    }
  }
}