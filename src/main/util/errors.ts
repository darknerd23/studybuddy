import type { AppErrorShape } from '@shared/types'

/** 业务错误：message 可直接展示给管理员 */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'AppError'
  }
}

/** 解析失败：userMessage 用于界面提示 */
export class ParseError extends Error {
  constructor(
    public readonly code: string,
    public readonly userMessage: string
  ) {
    super(userMessage)
    this.name = 'ParseError'
  }
}

export class OcrError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OcrError'
  }
}

export class CancelledError extends Error {
  constructor() {
    super('已取消')
    this.name = 'CancelledError'
  }
}

export class ModelError extends Error {
  constructor(
    public readonly code: 'no_config' | 'timeout' | 'network' | 'http' | 'aborted' | 'bad_response' | 'invalid_output',
    message: string,
    public readonly status?: number
  ) {
    super(message)
    this.name = 'ModelError'
  }
}

export function toAppErrorShape(err: unknown): AppErrorShape {
  if (err instanceof AppError) return { code: err.code, message: err.message }
  if (err instanceof ParseError) return { code: 'PARSE_FAILED', message: err.userMessage }
  if (err instanceof ModelError) return { code: `MODEL_${err.code.toUpperCase()}`, message: err.message }
  if (err instanceof Error) return { code: 'INTERNAL', message: err.message || '操作失败，请重试' }
  return { code: 'INTERNAL', message: '操作失败，请重试' }
}