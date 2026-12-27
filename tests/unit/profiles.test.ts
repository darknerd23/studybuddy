import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProfileService } from '../../src/main/app/profiles'
import { Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { makeTmpDir } from '../helpers/tmp'

function seedShared(root: string): void {
  const db = new Db(join(root, 'studybuddy.db'))
  migrate(db)
  db.run(
    `INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
    'parent.pin_hash',
    JSON.stringify('hash-123'),
    new Date().toISOString()
  )
  db.run(
    `INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
    'practice.default_count',
    JSON.stringify(20),
    new Date().toISOString()
  )
  db.run(
    `INSERT INTO app_setting (key, value_json, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
    'active_grade',
    JSON.stringify(2),
    new Date().toISOString()
  )
  db.close()
}

describe('学习者档案 ProfileService', () => {
  it('首次启动生成主档案，并沿用原有数据目录（零迁移）', () => {
    const tmp = makeTmpDir('sb-profile-')
    try {
      const svc = new ProfileService(tmp.dir)
      const list = svc.list()
      expect(list).toHaveLength(1)
      expect(list[0].id).toBe('main')
      expect(list[0].primary).toBe(true)
      expect(list[0].active).toBe(true)
      expect(svc.activeDir()).toBe(tmp.dir)
      expect(existsSync(join(tmp.dir, 'learners.json'))).toBe(true)
    } finally {
      tmp.cleanup()
    }
  })

  it('新建学习者会复制家长密码/模型等共享设置，但学习数据独立', () => {
    const tmp = makeTmpDir('sb-profile-')
    try {
      seedShared(tmp.dir)
      const svc = new ProfileService(tmp.dir)
      const created = svc.create('  朵朵  ')

      expect(created.name).toBe('朵朵')
      expect(created.active).toBe(false)
      expect(created.dataDir).not.toBe(tmp.dir)

      const db = new Db(join(created.dataDir, 'studybuddy.db'))
      const pin = db.get<{ value_json: string }>('SELECT value_json FROM app_setting WHERE key = ?', 'parent.pin_hash')
      const count = db.get<{ value_json: string }>('SELECT value_json FROM app_setting WHERE key = ?', 'practice.default_count')
      const grade = db.get<{ value_json: string }>('SELECT value_json FROM app_setting WHERE key = ?', 'active_grade')
      expect(pin?.value_json).toBe(JSON.stringify('hash-123'))
      // 学习进度相关设置（年级/题量）不共享，保持新档案的默认值
      expect(count).toBeUndefined()
      expect(grade).toBeUndefined()
      db.close()
    } finally {
      tmp.cleanup()
    }
  })

  it('最多 5 个学习者，重名与空名会被拒绝', () => {
    const tmp = makeTmpDir('sb-profile-')
    try {
      const svc = new ProfileService(tmp.dir)
      expect(() => svc.create('   ')).toThrowError(/名字/)
      svc.create('A')
      expect(() => svc.create(' A ')).toThrowError(/同名/)
      svc.create('B')
      svc.create('C')
      svc.create('D')
      expect(() => svc.create('E')).toThrowError(/最多/)
    } finally {
      tmp.cleanup()
    }
  })

  it('切换、改名、移除：主档案与当前档案不可移除，移除只把目录归档', () => {
    const tmp = makeTmpDir('sb-profile-')
    try {
      const svc = new ProfileService(tmp.dir)
      const created = svc.create('明明')

      svc.switchTo(created.id)
      expect(svc.active().id).toBe(created.id)
      expect(() => svc.remove(created.id)).toThrowError(/正在使用/)
      expect(() => svc.remove('main')).toThrowError(/正在使用|初始档案/)

      svc.switchTo('main')
      expect(() => svc.remove('main')).toThrowError(/正在使用|初始档案/)

      const renamed = svc.rename(created.id, '明明2')
      expect(renamed.name).toBe('明明2')

      svc.remove(created.id)
      expect(svc.list()).toHaveLength(1)
      expect(existsSync(created.dataDir)).toBe(false)
      const registry = JSON.parse(readFileSync(join(tmp.dir, 'learners.json'), 'utf8')) as { learners: { id: string }[] }
      expect(registry.learners.map((l) => l.id)).toEqual(['main'])
    } finally {
      tmp.cleanup()
    }
  })

  it('syncSharedFromActive 把当前档案的家长密码同步给其他学习者', () => {
    const tmp = makeTmpDir('sb-profile-')
    try {
      seedShared(tmp.dir)
      const svc = new ProfileService(tmp.dir)
      const created = svc.create('豆豆')

      const mainDb = new Db(join(tmp.dir, 'studybuddy.db'))
      mainDb.run(
        `UPDATE app_setting SET value_json = ?, updated_at = ? WHERE key = ?`,
        JSON.stringify('hash-new'),
        new Date().toISOString(),
        'parent.pin_hash'
      )
      mainDb.close()

      svc.syncSharedFromActive()

      const childDb = new Db(join(created.dataDir, 'studybuddy.db'))
      const pin = childDb.get<{ value_json: string }>('SELECT value_json FROM app_setting WHERE key = ?', 'parent.pin_hash')
      expect(pin?.value_json).toBe(JSON.stringify('hash-new'))
      childDb.close()
    } finally {
      tmp.cleanup()
    }
  })
})
