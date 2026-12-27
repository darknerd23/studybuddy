import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createWorker, type Worker } from 'tesseract.js'
import { OcrError } from '../util/errors'
import type { OcrEngine, OcrResult } from './ocrAdapter'

const TESSDATA_FILES: { pkg: string; lang: string }[] = [
  { pkg: 'chi_sim', lang: 'chi_sim' },
  { pkg: 'eng', lang: 'eng' }
]

export interface EnsureTessdataResult {
  dir: string
  missing: string[]
}

/**
 * 把 npm 包内的离线语言包复制到数据目录，避免运行时访问网络。
 * appPath：开发态为工程根目录，打包后为 app.asar 路径。
 */
export function ensureTessdata(tessdataDir: string, appPath: string, cwd: string = process.cwd()): EnsureTessdataResult {
  mkdirSync(tessdataDir, { recursive: true })
  const missing: string[] = []
  for (const { pkg, lang } of TESSDATA_FILES) {
    const target = join(tessdataDir, `${lang}.traineddata.gz`)
    if (existsSync(target)) continue
    const candidates = [
      join(appPath, 'node_modules', '@tesseract.js-data', pkg, '4.0.0_best_int', `${lang}.traineddata.gz`),
      join(cwd, 'node_modules', '@tesseract.js-data', pkg, '4.0.0_best_int', `${lang}.traineddata.gz`)
    ]
    const source = candidates.find((p) => existsSync(p))
    if (source) {
      copyFileSync(source, target)
    } else {
      missing.push(lang)
    }
  }
  return { dir: tessdataDir, missing }
}

/** Tesseract.js 离线 OCR 引擎：同一时刻串行处理，复用 worker */
export class TesseractOcrEngine implements OcrEngine {
  private workerPromise: Promise<Worker> | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private readonly languages: string

  constructor(
    private readonly options: {
      tessdataDir: string
      languages?: string[]
    }
  ) {
    this.languages = (options.languages ?? ['chi_sim', 'eng']).join('+')
  }

  private async getWorker(): Promise<Worker> {
    if (!this.workerPromise) {
      this.workerPromise = createWorker(this.languages, 1, {
        langPath: this.options.tessdataDir,
        cachePath: this.options.tessdataDir,
        gzip: true
      }).catch((err) => {
        this.workerPromise = null
        throw err
      })
    }
    return this.workerPromise
  }

  async recognize(input: Buffer | string): Promise<OcrResult> {
    const run = async (): Promise<OcrResult> => {
      let worker: Worker
      try {
        worker = await this.getWorker()
      } catch {
        throw new OcrError('文字识别引擎初始化失败，请检查本地语言包是否完整')
      }
      try {
        const result = await worker.recognize(input)
        return {
          text: String(result.data.text ?? '').trim(),
          confidence: Number(result.data.confidence ?? 0)
        }
      } catch {
        throw new OcrError('文字识别失败，请稍后重试')
      }
    }
    const next = this.chain.then(run, run)
    this.chain = next.catch(() => undefined)
    return next
  }

  async terminate(): Promise<void> {
    if (!this.workerPromise) return
    try {
      const worker = await this.workerPromise
      await worker.terminate()
    } catch {
      // 忽略终止异常
    }
    this.workerPromise = null
  }
}