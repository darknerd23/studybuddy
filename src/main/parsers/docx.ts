import mammoth from 'mammoth'
import { ParseError } from '../util/errors'
import { stripInline } from './htmlText'
import { assembleLinear } from './structure'
import type { ParseOutput } from './types'

/** 解析 Word（.docx）：mammoth 转 HTML，按 Heading1~6 与段落还原章节结构 */
export async function parseDocx(filePath: string): Promise<ParseOutput> {
  let html = ''
  try {
    const result = await mammoth.convertToHtml({ path: filePath })
    html = result.value ?? ''
  } catch {
    throw new ParseError('DOCX_PARSE_FAILED', '无法读取这份 Word 文档，文件可能已损坏或不是 .docx 格式')
  }

  const units: { page: number | null; text: string; headingLevel?: number }[] = []
  const blockRe = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>|<p[^>]*>([\s\S]*?)<\/p>|<li[^>]*>([\s\S]*?)<\/li>/gi
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(html)) !== null) {
    if (match[1]) {
      const text = stripInline(match[2])
      if (text) units.push({ page: null, text, headingLevel: Math.min(3, Number(match[1])) })
    } else {
      const text = stripInline(match[3] ?? match[4] ?? '')
      if (text) units.push({ page: null, text })
    }
  }

  if (units.length === 0) {
    throw new ParseError('DOCX_EMPTY', '这份 Word 文档里没有可读取的文字内容')
  }

  const output = assembleLinear(units)
  if (output.pages.length === 0) {
    output.pages.push({ page: 1, text: units.map((u) => u.text).join('\n') })
  }
  return output
}