import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { ensureTessdata, TesseractOcrEngine } from '../../src/main/ocr/tesseractEngine'
import { makeTmpDir } from '../helpers/tmp'

// 真实 OCR 验证较慢，默认跳过；验证时设置环境变量 RUN_OCR_TEST=1
const runReal = process.env['RUN_OCR_TEST'] === '1'

describe.runIf(runReal)('真实 Tesseract 中文 OCR', () => {
  const tmp = makeTmpDir()
  const engine = new TesseractOcrEngine({ tessdataDir: tmp.dir, languages: ['chi_sim'] })

  afterAll(async () => {
    await engine.terminate()
    tmp.cleanup()
  })

  it('离线识别中文印刷体图片并命中关键词', async () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const ensured = ensureTessdata(tmp.dir, root)
    expect(ensured.missing).toEqual([])
    const png = fileURLToPath(new URL('../fixtures/ocr-sample.png', import.meta.url))
    const result = await engine.recognize(png)
    expect(result.confidence).toBeGreaterThan(50)
    expect(result.text.replace(/\s+/g, '')).toContain('长方形')
  }, 120000)
})