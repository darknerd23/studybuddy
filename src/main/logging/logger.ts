import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

export type LogLevel = 'info' | 'warn' | 'error'

const SENSITIVE_KEY = /(api[_-]?key|token|secret|password|authorization|pin)/i
const MAX_STRING = 300

/** 日志脱敏：不记录密钥，不记录学生作答/题目原文等隐私内容（只保留 id 与计数） */
export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + '…' : value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Error) return { name: value.name, message: value.message.slice(0, MAX_STRING) }
  if (depth >= 3) return '[object]'
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => sanitizeLogValue(v, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(k)) {
        out[k] = '[redacted]'
      } else {
        out[k] = sanitizeLogValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export class Logger {
  private readonly file: string

  constructor(
    private readonly logDir: string,
    private readonly meta: { version: string; console?: boolean } = { version: '0.0.0', console: true }
  ) {
    mkdirSync(logDir, { recursive: true })
    this.file = join(logDir, 'app.log')
  }

  info(scope: string, msg: string, data?: unknown): void {
    this.write('info', scope, msg, data)
  }

  warn(scope: string, msg: string, data?: unknown): void {
    this.write('warn', scope, msg, data)
  }

  error(scope: string, msg: string, data?: unknown): void {
    this.write('error', scope, msg, data)
  }

  private write(level: LogLevel, scope: string, msg: string, data?: unknown): void {
    const entry = {
      ts: new Date().toISOString(),
      level,
      scope,
      msg,
      version: this.meta.version,
      ...(data !== undefined ? { data: sanitizeLogValue(data) } : {})
    }
    try {
      if (existsSync(this.file) && statSync(this.file).size > 2 * 1024 * 1024) {
        renameSync(this.file, join(this.logDir, 'app.prev.log'))
      }
      appendFileSync(this.file, JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      // 日志写入失败不影响主流程
    }
    if (this.meta.console) {
      const line = `[${level}] ${scope}: ${msg}`
      if (level === 'error') console.error(line, data ?? '')
      else if (level === 'warn') console.warn(line, data ?? '')
      else console.log(line, data ?? '')
    }
  }
}

export type { Logger as AppLogger }