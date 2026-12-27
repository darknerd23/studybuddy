import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LearnerProfileDTO } from '@shared/types'
import { Db, type SqlParam } from '../db/connection'
import { migrate } from '../db/migrations'
import type { Logger } from '../logging/logger'
import { AppError } from '../util/errors'
import { nowIso, uid } from '../util/helpers'

export interface LearnerRecord {
  id: string
  name: string
  /** 该学习者的数据目录（初次创建的档案直接沿用应用数据目录） */
  dir: string
  createdAt: string
  primary?: boolean
}

interface Registry {
  version: 1
  activeId: string
  learners: LearnerRecord[]
}

const MAX_LEARNERS = 5
const LEARNERS_DIR = 'learners'
/** 需要在多个学习者之间共享的设置项（管理密码、模型、语音开关等） */
const SHARED_SETTING_PREFIXES = ['parent.', 'ai.', 'tts_', 'voice_', 'ocr.']
const SHARED_SETTING_KEYS = new Set(['tts_enabled', 'voice_enabled', 'parent_hint'])

function isSharedSetting(key: string): boolean {
  return SHARED_SETTING_KEYS.has(key) || SHARED_SETTING_PREFIXES.some((p) => key.startsWith(p))
}

/**
 * 学习者档案（账号）管理：1~5 个学生各自独立的学习数据。
 * 每个学习者是一个独立的数据目录（各自一份 SQLite 与教材文件），因此进度、错题、题库天然隔离；
 * 管理密码与模型配置属于全家共享，切换/新建时自动同步。
 */
export class ProfileService {
  private readonly registryPath: string

  constructor(
    private readonly baseDir: string,
    private readonly logger?: Logger
  ) {
    this.registryPath = join(baseDir, 'learners.json')
  }

  /* --------------------------------- 读取 --------------------------------- */

  private read(): Registry {
    if (!existsSync(this.registryPath)) {
      const registry: Registry = {
        version: 1,
        activeId: 'main',
        learners: [
          {
            id: 'main',
            name: '宝贝',
            dir: this.baseDir,
            createdAt: nowIso(),
            primary: true
          }
        ]
      }
      this.write(registry)
      return registry
    }
    try {
      const parsed = JSON.parse(readFileSync(this.registryPath, 'utf8')) as Registry
      if (!parsed || !Array.isArray(parsed.learners) || parsed.learners.length === 0) throw new Error('bad registry')
      const learners = parsed.learners.map((l) => ({
        ...l,
        dir: l.primary ? this.baseDir : l.dir || join(this.baseDir, LEARNERS_DIR, l.id)
      }))
      const activeId = learners.some((l) => l.id === parsed.activeId) ? parsed.activeId : learners[0].id
      return { version: 1, activeId, learners }
    } catch (err) {
      this.logger?.warn('profile', 'learners.json 读取失败，回退到初始档案', err)
      const fallback: Registry = {
        version: 1,
        activeId: 'main',
        learners: [{ id: 'main', name: '宝贝', dir: this.baseDir, createdAt: nowIso(), primary: true }]
      }
      this.write(fallback)
      return fallback
    }
  }

  private write(registry: Registry): void {
    if (!existsSync(this.baseDir)) mkdirSync(this.baseDir, { recursive: true })
    writeFileSync(this.registryPath, JSON.stringify(registry, null, 2), 'utf8')
  }

  list(): LearnerProfileDTO[] {
    const registry = this.read()
    return registry.learners.map((l) => ({
      id: l.id,
      name: l.name,
      active: l.id === registry.activeId,
      primary: !!l.primary,
      createdAt: l.createdAt,
      dataDir: l.dir
    }))
  }

  active(): LearnerRecord {
    const registry = this.read()
    return registry.learners.find((l) => l.id === registry.activeId) ?? registry.learners[0]
  }

  activeDir(): string {
    return this.active().dir
  }

  count(): number {
    return this.read().learners.length
  }

  /* --------------------------------- 写入 --------------------------------- */

  create(rawName: string): LearnerProfileDTO {
    const registry = this.read()
    if (registry.learners.length >= MAX_LEARNERS) {
      throw new AppError('LIMIT_REACHED', `最多只能有 ${MAX_LEARNERS} 个学习者，请先删除不用的档案`)
    }
    const name = rawName.trim().slice(0, 12)
    if (!name) throw new AppError('INVALID_NAME', '请填写学习者名字')
    if (registry.learners.some((l) => l.name === name)) {
      throw new AppError('DUPLICATE_NAME', '已经有同名的学习者了，换个名字吧')
    }
    const id = uid().replace(/-/g, '').slice(0, 10)
    const dir = join(this.baseDir, LEARNERS_DIR, id)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

    // 新学习者继承管理密码、模型配置等全家族共享的设置
    const activeDir = this.active().dir
    if (activeDir !== dir) {
      try {
        this.copyShared(activeDir, dir)
      } catch (err) {
        this.logger?.warn('profile', 'copy shared settings failed', err)
      }
    }

    registry.learners.push({ id, name, dir, createdAt: nowIso() })
    this.write(registry)
    this.logger?.info('profile', 'learner created', { id, name })
    return this.list().find((l) => l.id === id)!
  }

  rename(id: string, rawName: string): LearnerProfileDTO {
    const registry = this.read()
    const target = registry.learners.find((l) => l.id === id)
    if (!target) throw new AppError('NOT_FOUND', '学习者不存在')
    const name = rawName.trim().slice(0, 12)
    if (!name) throw new AppError('INVALID_NAME', '请填写学习者名字')
    if (registry.learners.some((l) => l.id !== id && l.name === name)) {
      throw new AppError('DUPLICATE_NAME', '已经有同名的学习者了，换个名字吧')
    }
    target.name = name
    this.write(registry)
    return this.list().find((l) => l.id === id)!
  }

  /** 删除档案：只把数据目录改名移出（不物理删除），主档案不允许删除 */
  remove(id: string): void {
    const registry = this.read()
    const target = registry.learners.find((l) => l.id === id)
    if (!target) throw new AppError('NOT_FOUND', '学习者不存在')
    if (target.id === registry.activeId) throw new AppError('ACTIVE_PROFILE', '正在使用的学习者不能删除，请先切换到其他学习者')
    if (target.primary) throw new AppError('PRIMARY_PROFILE', '初始档案不能删除，可以改个名字继续用')
    const moved = `${target.dir}-removed-${Date.now()}`
    try {
      if (existsSync(target.dir)) renameSync(target.dir, moved)
    } catch (err) {
      throw new AppError('REMOVE_FAILED', `数据目录无法移走（可能被占用）：${(err as Error).message}`)
    }
    registry.learners = registry.learners.filter((l) => l.id !== id)
    this.write(registry)
    this.logger?.info('profile', 'learner removed', { id, moved })
  }

  switchTo(id: string): LearnerProfileDTO {
    const registry = this.read()
    const target = registry.learners.find((l) => l.id === id)
    if (!target) throw new AppError('NOT_FOUND', '学习者不存在')
    registry.activeId = id
    this.write(registry)
    return this.list().find((l) => l.id === id)!
  }

  /**
   * 把当前学习者的「共享设置」同步给其他学习者（模型配置、管理密码、语音开关）。
   * 管理员改一次模型或密码，所有学生的档案都会更新。
   */
  syncSharedFromActive(): void {
    const registry = this.read()
    const activeDir = registry.learners.find((l) => l.id === registry.activeId)?.dir
    if (!activeDir) return
    for (const learner of registry.learners) {
      if (learner.dir === activeDir) continue
      try {
        this.copyShared(activeDir, learner.dir)
      } catch (err) {
        this.logger?.warn('profile', 'sync shared settings failed', { learner: learner.id, err })
      }
    }
  }

  /* --------------------------------- 内部 --------------------------------- */

  private copyShared(fromRoot: string, toRoot: string): void {
    const fromPath = join(fromRoot, 'studybuddy.db')
    if (!existsSync(fromPath)) return
    if (!existsSync(toRoot)) mkdirSync(toRoot, { recursive: true })
    const toPath = join(toRoot, 'studybuddy.db')
    const from = new Db(fromPath)
    const to = new Db(toPath)
    try {
      migrate(to, { logger: this.logger })
      const configs = from.all<Record<string, SqlParam>>('SELECT * FROM model_config')
      if (configs.length > 0) {
        to.run('DELETE FROM model_config')
        for (const row of configs) {
          const keys = Object.keys(row)
          to.run(
            `INSERT INTO model_config (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
            ...keys.map((k) => row[k])
          )
        }
      }
      const settings = from.all<{ key: string; value_json: string }>('SELECT key, value_json FROM app_setting')
      for (const item of settings) {
        if (!isSharedSetting(item.key)) continue
        to.run(
          'INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
          item.key,
          item.value_json,
          nowIso()
        )
      }
    } finally {
      from.close()
      to.close()
    }
  }
}
