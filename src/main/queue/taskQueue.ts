import type { JobDTO } from '@shared/types'
import type { Db } from '../db/connection'
import type { JobRepo, JobRow } from '../repositories/jobRepo'
import { CancelledError } from '../util/errors'
import { safeJsonParse, sleep } from '../util/helpers'

export interface JobContext {
  readonly jobId: string
  /** 断点信息：从 checkpoint_json 读出，可修改后调用 saveCheckpoint 持久化 */
  readonly checkpoint: Record<string, unknown>
  saveCheckpoint(): void
  progress(progress: number, text?: string): void
  isCancelled(): boolean
  checkCancelled(): void
}

export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<void>

export function jobRowToDTO(row: JobRow): JobDTO {
  const payload = safeJsonParse<Record<string, unknown>>(row.payload_json, {})
  const textbookId = typeof payload.textbookId === 'string' ? payload.textbookId : null
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    progress: row.progress,
    progressText: row.progress_text,
    errorMessage: row.error_message,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    textbookId,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at
  }
}

interface QueueOptions {
  concurrency?: number
  pollMs?: number
  logger?: { info: (s: string, m: string, d?: unknown) => void; warn: (s: string, m: string, d?: unknown) => void; error: (s: string, m: string, d?: unknown) => void }
}

/**
 * 持久化任务队列：任务状态存 SQLite，进程重启后自动接续。
 * 支持幂等入队、暂停/恢复/取消、失败重试、断点 checkpoint、进度事件。
 */
export class TaskQueue {
  private readonly handlers = new Map<string, JobHandler>()
  private readonly listeners = new Set<(job: JobDTO) => void>()
  private readonly cancelRequested = new Set<string>()
  private readonly pauseRequested = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private started = false
  private active = 0
  private ticking = false
  private readonly concurrency: number
  private readonly pollMs: number
  private readonly logger?: QueueOptions['logger']

  constructor(
    private readonly db: Db,
    private readonly repo: JobRepo,
    options: QueueOptions = {}
  ) {
    this.concurrency = options.concurrency ?? 2
    this.pollMs = options.pollMs ?? 250
    this.logger = options.logger
  }

  register(type: string, handler: JobHandler): void {
    this.handlers.set(type, handler)
  }

  onUpdate(listener: (job: JobDTO) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.timer = setInterval(() => this.tick(), this.pollMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
    this.tick()
  }

  stop(): void {
    this.started = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  enqueue(input: {
    type: string
    payload: unknown
    idempotencyKey?: string
    maxAttempts?: number
    priority?: number
  }): { job: JobRow; created: boolean } {
    const result = this.repo.enqueue(input)
    if (result.created) {
      this.emit(result.job.id)
      this.kick()
    }
    return result
  }

  pause(id: string): void {
    const row = this.repo.get(id)
    if (!row) return
    if (row.status === 'pending') {
      this.repo.setStatus(id, 'paused')
      this.emit(id)
    } else if (row.status === 'running') {
      this.pauseRequested.add(id)
    }
  }

  resume(id: string): void {
    const row = this.repo.get(id)
    if (!row || row.status !== 'paused') return
    this.repo.setStatus(id, 'pending')
    this.emit(id)
    this.kick()
  }

  cancel(id: string): void {
    const row = this.repo.get(id)
    if (!row) return
    if (row.status === 'pending' || row.status === 'paused') {
      this.repo.markCanceled(id)
      this.emit(id)
    } else if (row.status === 'running') {
      this.cancelRequested.add(id)
    }
  }

  /** 当前是否有任务正在执行或等待执行（恢复备份前检查用） */
  isIdle(): boolean {
    return this.active === 0 && this.repo.pendingCount() === 0
  }

  /** 仅用于测试与优雅退出：等待队列清空 */
  async whenIdle(timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (this.active === 0 && this.repo.pendingCount() === 0) return
      await sleep(10)
    }
    throw new Error('等待任务队列空闲超时')
  }

  private kick(): void {
    if (!this.started) return
    queueMicrotask(() => this.tick())
  }

  private tick(): void {
    if (!this.started || this.ticking) return
    this.ticking = true
    try {
      while (this.active < this.concurrency) {
        const job = this.repo.claimNext()
        if (!job) break
        const handler = this.handlers.get(job.type)
        if (!handler) {
          this.repo.fail(job.id, `未注册的任务类型：${job.type}`)
          this.emit(job.id)
          continue
        }
        this.active++
        this.emit(job.id)
        void this.runJob(job, handler)
      }
    } finally {
      this.ticking = false
    }
  }

  private async runJob(job: JobRow, handler: JobHandler): Promise<void> {
    const checkpoint = safeJsonParse<Record<string, unknown>>(job.checkpoint_json ?? '{}', {})
    const ctx: JobContext = {
      jobId: job.id,
      checkpoint,
      saveCheckpoint: () => {
        this.db.run('UPDATE job SET checkpoint_json = ? WHERE id = ?', JSON.stringify(checkpoint), job.id)
      },
      progress: (progress, text) => {
        this.repo.setProgress(job.id, progress, text ?? null)
        this.emit(job.id)
      },
      isCancelled: () => this.cancelRequested.has(job.id) || this.pauseRequested.has(job.id),
      checkCancelled: () => {
        if (this.cancelRequested.has(job.id) || this.pauseRequested.has(job.id)) throw new CancelledError()
      }
    }
    try {
      await handler(job, ctx)
      if (this.cancelRequested.has(job.id)) {
        this.repo.markCanceled(job.id)
      } else if (this.pauseRequested.has(job.id)) {
        this.repo.setStatus(job.id, 'paused')
      } else {
        this.repo.complete(job.id)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (err instanceof CancelledError || this.cancelRequested.has(job.id)) {
        this.repo.markCanceled(job.id)
        this.logger?.info('queue', 'job canceled', { jobId: job.id, type: job.type })
      } else if (this.pauseRequested.has(job.id)) {
        this.repo.setStatus(job.id, 'paused')
      } else {
        const status = this.repo.retryOrFail(job.id, message)
        this.logger?.warn('queue', 'job failed', { jobId: job.id, type: job.type, status, message })
      }
    } finally {
      this.cancelRequested.delete(job.id)
      this.pauseRequested.delete(job.id)
      this.active--
      this.emit(job.id)
      this.kick()
    }
  }

  private emit(jobId: string): void {
    const row = this.repo.get(jobId)
    if (!row) return
    const dto = jobRowToDTO(row)
    for (const listener of this.listeners) {
      try {
        listener(dto)
      } catch {
        // 监听器异常不影响队列
      }
    }
  }
}