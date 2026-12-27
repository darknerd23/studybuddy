import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LEGACY_DATA_DIR_NAME, migrateLegacyUserData } from '../../src/main/app/dataMigration'

describe('改名后的数据目录自动迁移', () => {
  it('把旧目录的数据搬到新目录，并改写 learners.json 里的绝对路径', () => {
    const appData = mkdtempSync(join(tmpdir(), 'sb-migrate-'))
    try {
      const legacy = join(appData, LEGACY_DATA_DIR_NAME)
      mkdirSync(join(legacy, 'backups'), { recursive: true })
      mkdirSync(join(legacy, 'Cache'), { recursive: true })
      writeFileSync(join(legacy, 'studybuddy.db'), 'fake-db')
      writeFileSync(join(legacy, 'backups', 'b1.db'), 'backup')
      writeFileSync(
        join(legacy, 'learners.json'),
        JSON.stringify({
          version: 1,
          activeId: 'main',
          learners: [
            { id: 'main', name: '宝贝', dir: legacy, primary: true },
            { id: 'abc', name: '朵朵', dir: join(legacy, 'learners', 'abc') }
          ]
        })
      )

      const result = migrateLegacyUserData(appData, 'StudyBuddy', LEGACY_DATA_DIR_NAME)
      expect(result.migrated).toBe(true)
      expect(result.dir).toBe(join(appData, 'StudyBuddy'))

      const newDir = join(appData, 'StudyBuddy')
      expect(readFileSync(join(newDir, 'studybuddy.db'), 'utf8')).toBe('fake-db')
      expect(readFileSync(join(newDir, 'backups', 'b1.db'), 'utf8')).toBe('backup')

      const registryText = readFileSync(join(newDir, 'learners.json'), 'utf8')
      const registry = JSON.parse(registryText) as { activeId: string; learners: { id: string; dir: string }[] }
      expect(registry.activeId).toBe('main')
      expect(registry.learners[0].dir).toBe(newDir)
      expect(registry.learners[1].dir).toBe(join(newDir, 'learners', 'abc'))
      expect(registryText).not.toContain(LEGACY_DATA_DIR_NAME)

      // 第二次调用不重复搬（新目录已有数据库）
      const again = migrateLegacyUserData(appData, 'StudyBuddy', LEGACY_DATA_DIR_NAME)
      expect(again.migrated).toBe(false)
    } finally {
      try {
        rmSync(appData, { recursive: true, force: true })
      } catch {
        // Windows 偶发占用，忽略
      }
    }
  })
})
