import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../../src/main/app/context'
import { Db } from '../../src/main/db/connection'
import { migration001 } from '../../src/main/db/migrations/001_core'
import { migration002 } from '../../src/main/db/migrations/002_learning'
import { migrations } from '../../src/main/db/migrations'
import { Base64TestSecretStore } from '../../src/main/security/secretStore'
import { makeTmpDir } from '../helpers/tmp'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

async function setupAt(rootDir: string, opts: { markClean?: boolean } = {}): Promise<AppContext> {
  const ctx = await createAppContext({
    rootDir,
    secretStore: new Base64TestSecretStore(),
    version: '0.5.0-test',
    stage: 'test',
    enableOcr: false,
    consoleLog: false,
    queuePollMs: 10
  })
  cleanups.push(async () => {
    if (opts.markClean !== false) {
      try {
        ctx.markCleanExit()
      } catch {
        // 已关闭
      }
    }
    await ctx.close()
  })
  return ctx
}

async function setup(): Promise<{ ctx: AppContext; rootDir: string }> {
  const tmp = makeTmpDir()
  cleanups.push(tmp.cleanup)
  const ctx = await setupAt(tmp.dir)
  return { ctx, rootDir: tmp.dir }
}

describe('备份恢复与异常退出恢复', () => {
  it('恢复备份：校验通过后回到备份时刻的数据，并自动保留一份恢复前备份', async () => {
    const { ctx } = await setup()
    ctx.settings.set('profile', { name: '小明', grade: 2 })
    const backup = ctx.backups.create('manual')

    // 备份后继续修改数据
    ctx.settings.set('profile', { name: '小红', grade: 3 })
    ctx.settings.set('extra', { added: true })
    expect(ctx.settings.get('profile', null)).toEqual({ name: '小红', grade: 3 })

    const res = ctx.backups.restore(backup.id)
    expect(res.restoredFrom.id).toBe(backup.id)
    expect(res.migratedTo).toBe(migrations[migrations.length - 1].version)
    expect(res.safetyBackup.reason).toBe('pre_restore')
    expect(existsSync(res.safetyBackup.path)).toBe(true)

    // 数据回到备份时刻：profile 恢复，备份后才写入的 extra 消失
    expect(ctx.settings.get('profile', null)).toEqual({ name: '小明', grade: 2 })
    expect(ctx.settings.get('extra', null)).toBeNull()
    // 数据库仍可正常读写，恢复前备份也能在列表中看到
    ctx.settings.set('after_restore', { ok: true })
    expect(ctx.settings.get('after_restore', null)).toEqual({ ok: true })
    const list = ctx.backups.list(50)
    expect(list.some((b) => b.reason === 'pre_restore' && b.path === res.safetyBackup.path)).toBe(true)

    // 再恢复“恢复前备份”，可以回到恢复之前的最新数据
    const backToLatest = ctx.backups.restore(res.safetyBackup.id)
    expect(backToLatest.restoredFrom.id).toBe(res.safetyBackup.id)
    expect(ctx.settings.get('profile', null)).toEqual({ name: '小红', grade: 3 })
    expect(ctx.settings.get('extra', null)).toEqual({ added: true })
  })

  it('备份文件被篡改（校验和不匹配）时拒绝恢复，当前数据不受影响', async () => {
    const { ctx } = await setup()
    ctx.settings.set('k', { v: 1 })
    const backup = ctx.backups.create('manual')
    ctx.settings.set('k', { v: 2 })

    appendFileSync(backup.path, Buffer.from('tampered'))
    expect(() => ctx.backups.restore(backup.id)).toThrow(/校验失败/)
    expect(ctx.settings.get('k', null)).toEqual({ v: 2 })
    expect(ctx.backups.list(50).some((b) => b.reason === 'pre_restore')).toBe(false)
  })

  it('不存在的备份记录/被删除的备份文件给出可读错误', async () => {
    const { ctx } = await setup()
    expect(() => ctx.backups.restore('not-exist')).toThrow(/不存在/)
    const backup = ctx.backups.create('manual')
    // 用另一份路径不存在的记录模拟备份文件被手动删除
    const ghostPath = join(ctx.paths.backupsDir, 'ghost.db')
    const ghost = ctx.backupsRepo.insert({ path: ghostPath, size: 10, reason: 'manual', checksum: 'x' })
    expect(() => ctx.backups.restore(ghost.id)).toThrow(/备份文件不存在/)
  })

  it('恢复旧版本（v2）备份时自动迁移到最新版本并保留旧数据（迁移演练）', async () => {
    const { ctx } = await setup()
    const tmpOld = makeTmpDir()
    cleanups.push(tmpOld.cleanup)
    const oldPath = join(tmpOld.dir, 'old-v2.db')
    // 手工构造只应用了 001、002 的 v2 旧库，并写入一条设置数据
    const oldDb = new Db(oldPath)
    oldDb.exec(migration001.sql)
    oldDb.exec(migration002.sql)
    oldDb.run(
      'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)',
      1,
      '001_core',
      '2026-01-01T00:00:00.000Z'
    )
    oldDb.run(
      'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)',
      2,
      '002_learning',
      '2026-01-01T00:00:00.000Z'
    )
    oldDb.run(
      'INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?)',
      'legacy',
      JSON.stringify({ from: 'v2' }),
      '2026-01-01T00:00:00.000Z'
    )
    oldDb.userVersion = 2
    oldDb.close()

    const checksum = createHash('sha256').update(readFileSync(oldPath)).digest('hex')
    const row = ctx.backupsRepo.insert({ path: oldPath, size: statSync(oldPath).size, reason: 'manual', checksum })
    const res = ctx.backups.restore(row.id)
    expect(res.migratedTo).toBe(migrations[migrations.length - 1].version)
    expect(ctx.db.userVersion).toBe(migrations[migrations.length - 1].version)
    // 旧数据保留
    expect(ctx.settings.get('legacy', null)).toEqual({ from: 'v2' })
    // 新版本结构已就绪
    expect(ctx.db.all<{ name: string }>('PRAGMA table_info(fsrs_card)').map((c) => c.name)).toContain('memory_state_json')
    expect(ctx.db.all<{ name: string }>('PRAGMA table_info(homework_page)').map((c) => c.name)).toContain('ocr_error')
    expect(ctx.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM cause_tag')?.c).toBe(6)
  })

  it('上次未正常退出会标记异常恢复；正常退出后不再提示', async () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    // 第一次启动但不写入 clean（模拟崩溃/强制结束）
    const ctx1 = await setupAt(tmp.dir, { markClean: false })
    expect(ctx1.info().crashRecovered).toBe(false)
    ctx1.settings.set('app.run_state', 'running')
    await ctx1.close()

    const ctx2 = await setupAt(tmp.dir)
    expect(ctx2.crashRecovered).toBe(true)
    expect(ctx2.info().crashRecovered).toBe(true)
    ctx2.markCleanExit()
    await ctx2.close()

    const ctx3 = await setupAt(tmp.dir)
    expect(ctx3.crashRecovered).toBe(false)
  })
})