export interface OcrResult {
  text: string
  confidence: number
}

/** OCR 引擎适配器接口：业务层只依赖此接口，可替换为其他引擎 */
export interface OcrEngine {
  recognize(input: Buffer | string): Promise<OcrResult>
  terminate(): Promise<void>
}

/** 测试与无 OCR 环境使用的空实现：永远抛出可读错误 */
export class UnavailableOcrEngine implements OcrEngine {
  async recognize(): Promise<OcrResult> {
    throw new Error('当前环境未启用文字识别引擎')
  }

  async terminate(): Promise<void> {
    // no-op
  }
}