import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Db } from '../../src/main/db/connection'
import { migrate, migrations } from '../../src/main/db/migrations'
import { migration001 } from '../../src/main/db/migrations/001_core'
import { makeTmpDir } from '../helpers/tmp'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

describe('数据库迁移', () => {
  it('全新数据库按顺序迁移到最新版本，并启用 WAL', () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    const db = new Db(join(tmp.dir, 'fresh.db'))
    cleanups.push(() => db.close())

    expect(db.journalMode()).toBe('wal')
    expect(db.userVersion).toBe(0)

    const LATEST = migrations[migrations.length - 1].version
    const result = migrate(db)
    expect(result.applied).toEqual(migrations.map((m) => m.version))
    expect(db.userVersion).toBe(LATEST)

    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((t) => t.name)
    for (const expected of [
      'app_setting',
      'model_config',
      'textbook',
      'chapter',
      'knowledge_point',
      'textbook_chunk',
      'job',
      'backup_record',
      'question',
      'practice_session',
      'mistake',
      'homework_photo',
      'extracted_homework_question',
      'weakness_analysis_snapshot'
    ]) {
      expect(tables).toContain(expected)
    }

    const tags = db.all<{ code: string }>('SELECT code FROM cause_tag ORDER BY sort_order')
    expect(tags.map((t) => t.code)).toEqual([
      'concept_unclear',
      'misread',
      'calculation',
      'method_missing',
      'careless',
      'transfer_fail'
    ])

    // 幂等：再次调用不会重复执行
    const again = migrate(db)
    expect(again.applied).toEqual([])
    expect(db.userVersion).toBe(LATEST)
    // 阶段 3 新增字段：fsrs_card.memory_state_json 存在
    const fsrsCols = db.all<{ name: string }>('PRAGMA table_info(fsrs_card)').map((c) => c.name)
    expect(fsrsCols).toContain('memory_state_json')
  })

  it('从 v1 升级到最新版本：保留已有数据并触发升级前回调', () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    const db = new Db(join(tmp.dir, 'v1.db'))
    cleanups.push(() => db.close())

    // 构造一个只应用了 001 的旧库，并写入一条教材数据
    db.tx(() => {
      db.exec(migration001.sql)
      db.run(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)',
        1,
        '001_core',
        new Date().toISOString()
      )
      db.userVersion = 1
    })
    db.run(
      `INSERT INTO textbook (id, title, subject, grade, file_name, file_path, file_hash, file_type, file_size, page_count, parse_status, analysis_status, current_version, created_at, updated_at)
       VALUES ('tb-1','旧版教材','math',2,'old.pdf','/tmp/old.pdf','hash-old','pdf',100,3,'done','done',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`
    )

    let hookArgs: [number, number] | null = null
    const result = migrate(db, {
      beforeUpgrade: (from, to) => {
        hookArgs = [from, to]
      }
    })
    const LATEST = migrations[migrations.length - 1].version
    expect(hookArgs).toEqual([1, LATEST])
    expect(result.applied).toEqual(migrations.filter((m) => m.version > 1).map((m) => m.version))
    expect(db.userVersion).toBe(LATEST)

    const row = db.get<{ title: string }>("SELECT title FROM textbook WHERE id = 'tb-1'")
    expect(row?.title).toBe('旧版教材')
    // 005 迁移：老教材默认归为小学，知识点学段随教材回填
    const staged = db.get<{ stage: string }>("SELECT stage FROM textbook WHERE id = 'tb-1'")
    expect(staged?.stage).toBe('primary')
    const tags = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM cause_tag')
    expect(Number(tags?.c)).toBe(6)
  })

  it('迁移失败时整体回滚，版本号与数据保持不变', () => {
    const tmp = makeTmpDir()
    cleanups.push(tmp.cleanup)
    const db = new Db(join(tmp.dir, 'fail.db'))
    cleanups.push(() => db.close())
    migrate(db)
    const LATEST = migrations[migrations.length - 1].version
    expect(db.userVersion).toBe(LATEST)

    const bad = { version: 99, name: 'bad_migration', sql: 'CREATE TABLE should_rollback (a INTEGER); THIS IS NOT SQL;' }
    migrations.push(bad)
    try {
      expect(() => migrate(db)).toThrow()
    } finally {
      migrations.pop()
    }

    expect(db.userVersion).toBe(LATEST)
    const table = db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_rollback'")
    expect(table).toBeUndefined()
  })
})