import path from 'node:path'
import AdmZip from 'adm-zip'
import { XMLParser } from 'fast-xml-parser'
import { ParseError } from '../util/errors'
import { stripInline } from './htmlText'
import type { ParseOutput, RawChapter } from './types'
import { getAttr, toArray } from './xmlUtil'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true
})

function extractTitle(html: string): string {
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (titleTag) {
    const t = stripInline(titleTag[1])
    if (t) return t
  }
  const heading = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(html)
  if (heading) {
    const t = stripInline(heading[1])
    if (t) return t
  }
  return ''
}

function extractParagraphs(html: string): string[] {
  const body = html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  const blocks = body.split(/<\/p>|<\/div>|<\/h[1-6]>|<\/li>|<br\s*\/?>/i)
  const out: string[] = []
  for (const block of blocks) {
    const text = stripInline(block)
    if (text.length >= 2) out.push(text)
  }
  return out
}

/** 解析 EPUB：按 OPF spine 顺序读取每个 XHTML 文档，作为独立章节 */
export async function parseEpub(filePath: string): Promise<ParseOutput> {
  let zip: AdmZip
  try {
    zip = new AdmZip(filePath)
  } catch {
    throw new ParseError('EPUB_PARSE_FAILED', '无法读取这份 EPUB，文件可能已损坏')
  }

  const read = (name: string): string | null => {
    const entry = zip.getEntry(name)
    if (!entry) return null
    try {
      return zip.readAsText(entry)
    } catch {
      return null
    }
  }

  try {
    const containerXml = read('META-INF/container.xml')
    if (!containerXml) throw new Error('missing container')
    const container = parser.parse(containerXml)
    const rootfile = toArray(container?.container?.rootfiles?.rootfile)[0]
    const opfPath = getAttr(rootfile, '@_full-path')
    if (!opfPath) throw new Error('missing opf path')
    const opfXml = read(opfPath)
    if (!opfXml) throw new Error('missing opf')
    const opf = parser.parse(opfXml)
    const manifestItems = toArray(opf?.package?.manifest?.item)
    const spineRefs = toArray(opf?.package?.spine?.itemref)
    const idMap = new Map<string, string>()
    for (const item of manifestItems) {
      const id = getAttr(item, '@_id')
      const href = getAttr(item, '@_href')
      if (id && href) idMap.set(id, href)
    }
    const opfDir = path.posix.dirname(opfPath)

    const chapters: RawChapter[] = []
    const pages: { page: number; text: string }[] = []

    spineRefs.forEach((ref, i) => {
      const idref = getAttr(ref, '@_idref')
      const href = idref ? idMap.get(idref) : undefined
      if (!href) return
      const fullPath = path.posix.normalize(path.posix.join(opfDir, decodeURIComponent(href)))
      const html = read(fullPath)
      if (!html) return
      const pageNo = i + 1
      const title = extractTitle(html) || `第 ${pageNo} 部分`
      const paragraphs = extractParagraphs(html).filter((p, idx) => !(idx === 0 && p === title))
      chapters.push({
        title,
        level: 1,
        pageStart: pageNo,
        pageEnd: pageNo,
        paragraphs: paragraphs.map((text) => ({ page: pageNo, text }))
      })
      pages.push({ page: pageNo, text: [title, ...paragraphs].join('\n') })
    })

    if (chapters.length === 0) {
      throw new ParseError('EPUB_EMPTY', '这份 EPUB 里没有找到可读取的正文内容')
    }
    return { pages, chapters, warnings: [], usedOcr: false }
  } catch (err) {
    if (err instanceof ParseError) throw err
    throw new ParseError('EPUB_PARSE_FAILED', '无法解析这份 EPUB，文件结构可能不完整')
  }
}

