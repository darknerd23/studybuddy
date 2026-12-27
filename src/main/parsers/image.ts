import type { OcrEngine } from '../ocr/ocrAdapter'
import { OcrError, ParseError } from '../util/errors'
import { assembleLinear } from './structure'
import type { ParseOutput } from './types'

/** 图片教材：走 OCR 适配器识别文字，再按标题启发式切章节 */
export async function parseImage(filePath: string, ocr: OcrEngine): Promise<ParseOutput> {
  let text = ''
  let confidence = 0
  try {
    const result = await ocr.recognize(filePath)
    text = result.text
    confidence = result.confidence
  } catch (err) {
    if (err instanceof OcrError || err instanceof ParseError) throw err
    throw new OcrError('文字识别失败，请稍后重试')
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (lines.length === 0) {
    throw new ParseError('OCR_EMPTY', '没有从图片中识别到文字，请换一张更清晰、光线更均匀的图片')
  }

  const output = assembleLinear(lines.map((line) => ({ page: 1, text: line })))
  output.usedOcr = true
  output.warnings.push(`文字识别置信度约 ${Math.round(confidence)}%，建议管理员核对识别结果`)
  return output
}