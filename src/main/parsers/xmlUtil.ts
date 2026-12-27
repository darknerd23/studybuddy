/** fast-xml-parser 输出结构的小工具（单值与数组混用是常态） */

export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

export function getAttr(node: any, ...names: string[]): string | undefined {
  if (!node || typeof node !== 'object') return undefined
  for (const name of names) {
    const v = node[name]
    if (v !== undefined && v !== null) return String(v)
  }
  return undefined
}

/** 取节点文本：字符串/数字直接返回，带属性的文本节点取 #text */
export function textOf(node: any): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (typeof node === 'object' && '#text' in node) return String((node as Record<string, unknown>)['#text'] ?? '')
  return ''
}