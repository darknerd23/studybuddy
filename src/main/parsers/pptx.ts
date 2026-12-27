import AdmZip from 'adm-zip'
import { XMLParser } from 'fast-xml-parser'
import { ParseError } from '../util/errors'
import type { ParseOutput, RawChapter } from './types'
import { getAttr, textOf, toArray } from './xmlUtil'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true
})

function paragraphText(p: any): string {
  const parts: string[] = []
  for (const key of ['r', 'fld']) {
    for (const run of toArray(p?.[key])) {
      parts.push(textOf(run?.t))
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

function slideNumber(entryName: string): number {
  const m = /slide(\d+)\.xml$/.exec(entryName)
  return m ? Number(m[1]) : 0
}

/**
 * 解析 PPTX：按 presentation.xml 中的幻灯片顺序读取每页标题与正文。
 * 每张幻灯片作为一个章节，页码即幻灯片序号。
 */
export async function parsePptx(filePath: string): Promise<ParseOutput> {
  let zip: AdmZip
  try {
    zip = new AdmZip(filePath)
  } catch {
    throw new ParseError('PPTX_PARSE_FAILED', '无法读取这份 PPT，文件可能已损坏或不是 .pptx 格式')
  }

  const entries = zip.getEntries()
  const read = (name: string): string | null => {
    const entry = zip.getEntry(name)
    if (!entry) return null
    try {
      return zip.readAsText(entry)
    } catch {
      return null
    }
  }

  // 解析 presentation.xml 与关系表，得到幻灯片真实顺序
  let slidePaths: string[] = []
  try {
    const presXml = read('ppt/presentation.xml')
    const relsXml = read('ppt/_rels/presentation.xml.rels')
    if (presXml && relsXml) {
      const pres = parser.parse(presXml)
      const rels = parser.parse(relsXml)
      const relMap = new Map<string, string>()
      for (const rel of toArray(rels?.Relationships?.Relationship)) {
        const id = getAttr(rel, '@_Id', '@_id')
        const target = getAttr(rel, '@_Target', '@_target')
        if (id && target) relMap.set(id, target)
      }
      for (const sldId of toArray(pres?.presentation?.sldIdLst?.sldId)) {
        const rid = getAttr(sldId, '@_id', '@_r:id')
        const target = rid ? relMap.get(rid) : undefined
        if (target) {
          const normalized = target.startsWith('/') ? target.slice(1) : `ppt/${target.replace(/^\.\//, '')}`
          slidePaths.push(normalized)
        }
      }
    }
  } catch {
    slidePaths = []
  }
  if (slidePaths.length === 0) {
    slidePaths = entries
      .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName))
      .sort((a, b) => slideNumber(a.entryName) - slideNumber(b.entryName))
      .map((e) => e.entryName)
  }
  if (slidePaths.length === 0) {
    throw new ParseError('PPTX_EMPTY', '这份 PPT 里没有找到可读取的幻灯片')
  }

  const pages: { page: number; text: string }[] = []
  const chapters: RawChapter[] = []

  slidePaths.forEach((slidePath, i) => {
    const xml = read(slidePath)
    if (!xml) return
    const pageNo = i + 1
    let title = ''
    const bodies: string[] = []
    try {
      const doc = parser.parse(xml)
      for (const sp of toArray(doc?.sld?.cSld?.spTree?.sp)) {
        const ph = sp?.nvSpPr?.nvPr?.ph
        const phType = getAttr(ph, '@_type', '@_type')
        const isTitle = phType === 'title' || phType === 'ctrTitle'
        const paragraphs = toArray(sp?.txBody?.p)
          .map((p: any) => paragraphText(p))
          .filter(Boolean)
        if (paragraphs.length === 0) continue
        if (isTitle && !title) title = paragraphs.join(' ')
        else bodies.push(...paragraphs)
      }
    } catch {
      return
    }
    const pageTitle = title.trim() || `第 ${pageNo} 页`
    chapters.push({
      title: pageTitle,
      level: 1,
      pageStart: pageNo,
      pageEnd: pageNo,
      paragraphs: bodies.map((text) => ({ page: pageNo, text }))
    })
    pages.push({ page: pageNo, text: [pageTitle, ...bodies].join('\n') })
  })

  if (chapters.length === 0) {
    throw new ParseError('PPTX_EMPTY', '这份 PPT 里没有识别到文字内容')
  }
  return { pages, chapters, warnings: [], usedOcr: false }
}