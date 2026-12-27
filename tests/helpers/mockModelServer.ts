import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface MockRequestRecord {
  body: any
  headers: Record<string, string | string[] | undefined>
  method: string
  url: string
}

export interface MockServerHandle {
  url: string
  requests: MockRequestRecord[]
  close(): Promise<void>
}

/** 本地 OpenAI 兼容 Mock 服务：用于验证超时、重试、鉴权失败与正常响应 */
export async function startMockModelServer(
  handler: (ctx: { body: any; index: number; res: ServerResponse; req: IncomingMessage }) => void | Promise<void>
): Promise<MockServerHandle> {
  const requests: MockRequestRecord[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body: any = null
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      const index = requests.length
      requests.push({ body, headers: req.headers, method: req.method ?? '', url: req.url ?? '' })
      Promise.resolve(handler({ body, index, res, req })).catch(() => {
        if (!res.writableEnded) {
          res.statusCode = 500
          res.end('mock handler error')
        }
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

export function sendChatCompletion(res: ServerResponse, content: string, model = 'mock-model'): void {
  if (res.writableEnded) return
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ id: 'cmpl-mock', model, choices: [{ index: 0, message: { role: 'assistant', content } }] }))
}