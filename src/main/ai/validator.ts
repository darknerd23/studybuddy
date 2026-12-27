import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020'
import type { TSchema } from '@sinclair/typebox'

const ajv = new Ajv2020({ allErrors: true, strict: false })
const cache = new WeakMap<object, ValidateFunction>()

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** 用 TypeBox 生成的 JSON Schema 做 Ajv 校验（模型输出与 IPC 入参共用） */
export function validateWithSchema<T>(schema: TSchema, data: unknown): ValidationResult<T> {
  let validate = cache.get(schema as object)
  if (!validate) {
    validate = ajv.compile(schema as object)
    cache.set(schema as object, validate)
  }
  const ok = validate(data)
  if (ok) return { ok: true, value: data as T }
  const errors = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? '不符合要求'}`.trim())
  return { ok: false, errors }
}

export function formatValidationErrors(errors: string[], max = 3): string {
  return errors.slice(0, max).join('；')
}

/** 从模型文本中尽力提取 JSON（去掉 Markdown 代码围栏与前后说明文字） */
export function extractJson(text: string): unknown {
  let t = (text ?? '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  if (fence) t = fence[1].trim()
  try {
    return JSON.parse(t)
  } catch {
    // 继续尝试截取首个 { 到最后一个 }
  }
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(t.slice(start, end + 1))
    } catch {
      // 继续尝试数组
    }
  }
  const arrStart = t.indexOf('[')
  const arrEnd = t.lastIndexOf(']')
  if (arrStart >= 0 && arrEnd > arrStart) {
    try {
      return JSON.parse(t.slice(arrStart, arrEnd + 1))
    } catch {
      return null
    }
  }
  return null
}