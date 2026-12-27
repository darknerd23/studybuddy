import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Db } from '../../src/main/db/connection'
import { BackupRepo } from '../../src/main/repositories/backupRepo'
import { SettingsRepo } from '../../src/main/repositories/settingsRepo'
import { BackupService } from '../../src/main/services/backupService'
import { makeTestDb, makeTmpDir } from '../helpers/tmp'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

function setup(keep?: number) {
  const tmp = makeTmpDir()
  cleanups.push(tmp.cleanup)
  const db = makeTestDb(join(tmp.dir, 'app.db'))
  cleanups.push(() => db.close())
  const backupsDir = join(tmp.dir, 'backups')
  const repo = new BackupRepo(db)
  let current = Date.now()
  const service = new BackupService({
    db,
    repo,
    backupsDir,
    keep,
    now: () => current
  })
  return {
    db,
    backupsDir,
    repo,
    service,
    advance: (ms: number) => {
      current += ms
    }
  }
}

describe('备份服务', () => {
  it('创建在线备份，备份文件可独立打开并包含当前数据', () => {
    const { db, service, backupsDir } = setup()
    new SettingsRepo(db).set('hello', { a: 1, text: '备份测试' })

    const row = service.create('manual')
    expect(existsSync(row.path)).toBe(true)
    expect(row.path.startsWith(backupsDir)).toBe(true)
    expect(row.size).toBeGreaterThan(0)
    expect(row.checksum).toHaveLength(64)

    const list = service.list()
    expect(list).toHaveLength(1)
    expect(list[0].reason).toBe('manual')

    // 用独立连接打开备份文件校验数据完整性
    const restored = new Db(row.path)
    try {
      const value = new SettingsRepo(restored).get<{ a: number; text: string }>('hello', { a: 0, text: '' })
      expect(value).toEqual({ a: 1, text: '备份测试' })
      expect(restored.userVersion).toBe(db.userVersion)
    } finally {
      restored.close()
    }
  })

  it('超过保留数量时自动清理最旧的备份记录与文件', () => {
    const { service, backupsDir, advance } = setup(3)
    for (let i = 0; i < 5; i++) {
      advance(1000)
      service.create('manual')
    }
    const list = service.list()
    expect(list).toHaveLength(3)
    expect(readdirSync(backupsDir).filter((f) => f.endsWith('.db'))).toHaveLength(3)
  })

  it('每日自动备份 24 小时内只执行一次', () => {
    const { service, advance } = setup()
    expect(service.maybeDaily()).toBe(true)
    expect(service.maybeDaily()).toBe(false)
    advance(25 * 60 * 60 * 1000)
    expect(service.maybeDaily()).toBe(true)
    expect(service.list().filter((b) => b.reason === 'auto_daily')).toHaveLength(2)
  })

  it('事务进行中禁止备份，避免生成不一致快照', () => {
    const { db, service } = setup()
    expect(() =>
      db.tx(() => {
        service.create('manual')
      })
    ).toThrow('事务进行中不能创建备份')
  })
})