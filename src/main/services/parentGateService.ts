import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { ParentStatus, ParentVerifyResult } from '@shared/types'
import type { SettingsRepo } from '../repositories/settingsRepo'
import { AppError } from '../util/errors'

const MAX_ATTEMPTS = 5
const LOCK_MS = 60_000
const PIN_KEY = 'parent.pin_hash'
const FAIL_KEY = 'parent.fail_count'
const LOCK_KEY = 'parent.lock_until'

function hashPin(pin: string, salt: string): string {
  return scryptSync(pin, salt, 32).toString('hex')
}

/** 管理员解锁会话有效期：30 分钟 */
const UNLOCK_TTL_MS = 30 * 60_000

/** 管理员门：PIN 使用 scrypt 加盐哈希存储，连续输错 5 次锁定 1 分钟 */
export class ParentGateService {
  /** 主进程内的解锁到期时间戳（验证通过后由主进程持有，渲染进程无法伪造） */
  private unlockedUntil = 0

  constructor(private readonly settings: SettingsRepo) {}

  status(): ParentStatus {
    return { hasPin: this.settings.get<string | null>(PIN_KEY, null) != null }
  }

  /** 标记管理员已通过验证（由密码验证成功或首次设置密码时调用） */
  markUnlocked(ttlMs: number = UNLOCK_TTL_MS): void {
    this.unlockedUntil = Date.now() + ttlMs
  }

  /** 锁定管理中心（返回学习端时调用） */
  lock(): void {
    this.unlockedUntil = 0
  }

  /** 当前是否处于管理员解锁状态 */
  isUnlocked(): boolean {
    return this.unlockedUntil > Date.now()
  }

  setPin(pin: string): void {
    if (!/^\d{4,6}$/.test(pin)) throw new AppError('BAD_REQUEST', '管理密码需要是 4~6 位数字')
    if (this.status().hasPin) throw new AppError('BAD_REQUEST', '管理密码已设置。如需重置，请删除数据目录中的管理密码配置')
    const salt = randomBytes(16).toString('hex')
    this.settings.set(PIN_KEY, `scrypt$${salt}$${hashPin(pin, salt)}`)
    this.settings.set(FAIL_KEY, 0)
    this.settings.del(LOCK_KEY)
    this.markUnlocked()
  }

  verify(pin: string): ParentVerifyResult {
    const stored = this.settings.get<string | null>(PIN_KEY, null)
    if (!stored) {
      return { ok: false, lockedUntil: null, remainingAttempts: null, message: '尚未设置管理密码' }
    }
    const lockUntil = this.settings.get<number | null>(LOCK_KEY, null)
    if (lockUntil && lockUntil > Date.now()) {
      return {
        ok: false,
        lockedUntil: new Date(lockUntil).toISOString(),
        remainingAttempts: 0,
        message: '尝试次数过多，请 1 分钟后再试'
      }
    }

    const [scheme, salt, expectedHex] = stored.split('$')
    let ok = false
    if (scheme === 'scrypt' && salt && expectedHex) {
      const expected = Buffer.from(expectedHex, 'hex')
      const actual = Buffer.from(hashPin(pin, salt), 'hex')
      ok = expected.length === actual.length && timingSafeEqual(expected, actual)
    }

    if (ok) {
      this.settings.set(FAIL_KEY, 0)
      this.settings.del(LOCK_KEY)
      this.markUnlocked()
      return { ok: true, lockedUntil: null, remainingAttempts: null, message: null }
    }

    const fails = this.settings.get<number>(FAIL_KEY, 0) + 1
    if (fails >= MAX_ATTEMPTS) {
      const until = Date.now() + LOCK_MS
      this.settings.set(LOCK_KEY, until)
      this.settings.set(FAIL_KEY, 0)
      return {
        ok: false,
        lockedUntil: new Date(until).toISOString(),
        remainingAttempts: 0,
        message: '尝试次数过多，请 1 分钟后再试'
      }
    }
    this.settings.set(FAIL_KEY, fails)
    return {
      ok: false,
      lockedUntil: null,
      remainingAttempts: MAX_ATTEMPTS - fails,
      message: `密码不正确，还可以再试 ${MAX_ATTEMPTS - fails} 次`
    }
  }
}