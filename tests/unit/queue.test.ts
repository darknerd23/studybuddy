import { afterEach, describe, expect, it } from 'vitest'
import type { JobDTO } from '@shared/types'
import { JobRepo } from '../../src/main/repositories/jobRepo'
import { TaskQueue } from '../../src/main/queue/taskQueue'
import { sleep } from '../../src/main/util/helpers'
import { makeMemoryDb } from '../helpers/tmp'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

function setup(opts: { concurrency?: number } = {}) {
  const db = makeMemoryDb()
  const repo = new JobRepo(db)
  const queue = new TaskQueue(db, repo, { concurrency: opts.concurrency ?? 1, pollMs: 5 })
  cleanups.push(() => {
    queue.stop()
    db.close()
  })
  return { db, repo, queue }
}

describe('任务队列 TaskQueue', () => {
  it('相同幂等键只入队一次', () => {
    const { queue, repo } = setup()
    const first = queue.enqueue({ type: 't', payload: { a: 1 }, idempotencyKey: 'k1' })
    const second = queue.enqueue({ type: 't', payload: { a: 2 }, idempotencyKey: 'k1' })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.job.id).toBe(first.job.id)
    expect(repo.list()).toHaveLength(1)
    expect(JSON.parse(first.job.payload_json)).toEqual({ a: 1 })
  })

  it('执行成功：记录进度并标记完成，同时推送事件', async () => {
    const { queue, repo } = setup()
    const events: JobDTO[] = []
    queue.onUpdate((job) => events.push(job))
    let executed = 0
    queue.register('demo', async (job, ctx) => {
      executed++
      expect(job.attempts).toBe(1)
      ctx.progress(0.5, '处理中')
      ctx.checkpoint.step = 2
      ctx.saveCheckpoint()
    })
    const { job } = queue.enqueue({ type: 'demo', payload: {} })
    queue.start()
    await queue.whenIdle()

    const final = repo.get(job.id)!
    expect(executed).toBe(1)
    expect(final.status).toBe('done')
    expect(final.progress).toBe(1)
    expect(JSON.parse(final.checkpoint_json ?? '{}')).toEqual({ step: 2 })
    expect(events.some((e) => e.status === 'running')).toBe(true)
    expect(events.some((e) => e.status === 'done')).toBe(true)
  })

  it('首次失败自动重试，第二次成功', async () => {
    const { queue, repo } = setup()
    queue.register('flaky', async (job) => {
      if (job.attempts === 1) throw new Error('临时失败')
    })
    const { job } = queue.enqueue({ type: 'flaky', payload: {}, maxAttempts: 2 })
    queue.start()
    await queue.whenIdle()
    const final = repo.get(job.id)!
    expect(final.status).toBe('done')
    expect(final.attempts).toBe(2)
  })

  it('持续失败达到最大次数后标记 failed 并记录错误', async () => {
    const { queue, repo } = setup()
    queue.register('alwaysFail', async () => {
      throw new Error('永远失败')
    })
    const { job } = queue.enqueue({ type: 'alwaysFail', payload: {}, maxAttempts: 2 })
    queue.start()
    await queue.whenIdle()
    const final = repo.get(job.id)!
    expect(final.status).toBe('failed')
    expect(final.attempts).toBe(2)
    expect(final.error_message).toContain('永远失败')
  })

  it('取消运行中的任务：处理器感知取消后标记 canceled，不重试', async () => {
    const { queue, repo } = setup()
    let started = false
    queue.register('slow', async (_job, ctx) => {
      started = true
      for (let i = 0; i < 400; i++) {
        ctx.checkCancelled()
        await sleep(5)
      }
    })
    const { job } = queue.enqueue({ type: 'slow', payload: {}, maxAttempts: 3 })
    queue.start()
    for (let i = 0; i < 100 && !started; i++) await sleep(5)
    queue.cancel(job.id)
    await queue.whenIdle()
    const final = repo.get(job.id)!
    expect(final.status).toBe('canceled')
    expect(final.attempts).toBe(1)
  })

  it('未注册的任务类型直接失败并给出原因', async () => {
    const { queue, repo } = setup()
    const { job } = queue.enqueue({ type: 'unknown', payload: {} })
    queue.start()
    await queue.whenIdle()
    const final = repo.get(job.id)!
    expect(final.status).toBe('failed')
    expect(final.error_message).toContain('未注册的任务类型')
  })

  it('应用重启后：running 任务被退回待执行并自动续跑', async () => {
    const { queue, repo } = setup()
    // 模拟上次进程异常退出时残留的 running 任务
    const { job } = repo.enqueue({ type: 'resume', payload: {} })
    repo.claimNext()
    expect(repo.get(job.id)!.status).toBe('running')

    const reset = repo.resetInterrupted()
    expect(reset).toBe(1)
    expect(repo.get(job.id)!.status).toBe('pending')

    let ran = false
    queue.register('resume', async () => {
      ran = true
    })
    queue.start()
    await queue.whenIdle()
    expect(ran).toBe(true)
    expect(repo.get(job.id)!.status).toBe('done')
  })

  it('暂停与恢复待执行任务', async () => {
    const { queue, repo } = setup()
    let ran = false
    queue.register('later', async () => {
      ran = true
    })
    const { job } = queue.enqueue({ type: 'later', payload: {} })
    queue.pause(job.id)
    expect(repo.get(job.id)!.status).toBe('paused')
    queue.resume(job.id)
    expect(repo.get(job.id)!.status).toBe('pending')
    queue.start()
    await queue.whenIdle()
    expect(ran).toBe(true)
    expect(repo.get(job.id)!.status).toBe('done')
  })
})