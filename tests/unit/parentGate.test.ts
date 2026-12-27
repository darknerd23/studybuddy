import { describe, expect, it } from 'vitest'
import { SettingsRepo } from '../../src/main/repositories/settingsRepo'
import { ParentGateService } from '../../src/main/services/parentGateService'
import { AppError } from '../../src/main/util/errors'
import { makeMemoryDb } from '../helpers/tmp'

function setup() {
  const db = makeMemoryDb()
  const settings = new SettingsRepo(db)
  return { db, settings, gate: new ParentGateService(settings) }
}

describe('家长门 ParentGateService', () => {
  it('首次未设置密码；格式非法的密码被拒绝', () => {
    const { gate } = setup()
    expect(gate.status().hasPin).toBe(false)
    expect(() => gate.setPin('12')).toThrow(AppError)
    expect(() => gate.setPin('abcd')).toThrow(AppError)
    expect(gate.verify('1234').ok).toBe(false)
  })

  it('设置密码后可验证通过，数据库不存储明文密码', () => {
    const { gate, settings } = setup()
    gate.setPin('2580')
    expect(gate.status().hasPin).toBe(true)
    const stored = settings.get<string>('parent.pin_hash', '')
    expect(stored.startsWith('scrypt$')).toBe(true)
    expect(stored).not.toContain('2580')
    expect(gate.verify('2580').ok).toBe(true)
    expect(gate.verify('0000').ok).toBe(false)
    // 已设置后不允许无验证覆盖
    expect(() => gate.setPin('9999')).toThrow(AppError)
  })

  it('连续输错 5 次锁定 1 分钟，锁定期间正确密码也拒绝', () => {
    const { gate, settings } = setup()
    gate.setPin('123456')
    for (let i = 0; i < 4; i++) {
      const res = gate.verify('000000')
      expect(res.ok).toBe(false)
      expect(res.remainingAttempts).toBe(4 - i)
    }
    const fifth = gate.verify('000000')
    expect(fifth.ok).toBe(false)
    expect(fifth.remainingAttempts).toBe(0)
    expect(fifth.lockedUntil).toBeTruthy()

    const duringLock = gate.verify('123456')
    expect(duringLock.ok).toBe(false)
    expect(duringLock.message).toContain('尝试次数过多')

    // 模拟锁定到期
    settings.set('parent.lock_until', Date.now() - 1000)
    expect(gate.verify('123456').ok).toBe(true)
  })
})