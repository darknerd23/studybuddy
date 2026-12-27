import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'

export function makeTmpDir(prefix = 'studybuddy-test-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return {
    dir,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Windows 下偶发文件占用，忽略清理失败
      }
    }
  }
}

export function makeTestDb(filePath: string): Db {
  const db = new Db(filePath)
  migrate(db)
  return db
}

export function makeMemoryDb(): Db {
  const db = new Db(':memory:', { memory: true })
  migrate(db)
  return db
}