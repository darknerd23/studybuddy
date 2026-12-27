import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 旧版本（小学学习助手）使用的数据目录名 */
export const LEGACY_DATA_DIR_NAME = '小学学习助手'

/** 这些是 Chromium 的缓存/会话目录，迁移时跳过（可再生，没必要搬） */
const SKIP_ENTRIES = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'ShaderCache',
  'GrShaderCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUPersistentCache',
  'Session Storage',
  'blob_storage',
  'Network',
  'DevToolsActivePort',
  'Preferences',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket'
])

export interface DataMigrationResult {
  /** 应用最终使用的数据目录 */
  dir: string
  /** 本次是否真的做了迁移 */
  migrated: boolean
  /** 找到的旧目录（没有则为 null） */
  legacyDir: string | null
  /** 实际搬过来的顶层条目数量 */
  copied: number
  /** 迁移过程中的失败条目（不影响启动） */
  failures: string[]
}

function escapeForJson(value: string): string {
  return JSON.stringify(value).slice(1, -1)
}

/**
 * 递归复制目录。
 * 这里没有用 cpSync：在部分 Windows + Node 组合下，源路径含中文时 cpSync 会让进程直接崩掉，
 * 用 mkdir + copyFile 自己走一遍更稳，还能顺便跳过缓存目录。
 */
function copyTree(from: string, to: string): void {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true })
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (SKIP_ENTRIES.has(entry.name)) continue
      copyTree(join(from, entry.name), join(to, entry.name))
    }
    return
  }
  copyFileSync(from, to)
}

/**
 * 改名 StudyBuddy 后的数据目录迁移：
 * 旧目录（%APPDATA%\小学学习助手）里已经有教材、错题、学习进度时，自动搬到新目录（%APPDATA%\StudyBuddy），
 * 并把 learners.json 里记录的绝对路径改写到新目录，确保切换学习者后仍能找到各自的数据。
 * 旧目录原样保留（不删除、不移动），出问题可以直接回退。
 */
export function migrateLegacyUserData(
  appDataDir: string,
  newDirName = 'StudyBuddy',
  legacyDirName = LEGACY_DATA_DIR_NAME
): DataMigrationResult {
  const newDir = join(appDataDir, newDirName)
  const legacyDir = join(appDataDir, legacyDirName)
  const failures: string[] = []

  if (!existsSync(legacyDir)) {
    return { dir: newDir, migrated: false, legacyDir: null, copied: 0, failures }
  }
  // 新目录里已经有数据库，说明之前迁移过或用户已在新版本里用过，不再覆盖
  if (existsSync(join(newDir, 'studybuddy.db'))) {
    return { dir: newDir, migrated: false, legacyDir, copied: 0, failures }
  }

  mkdirSync(newDir, { recursive: true })
  let copied = 0
  for (const entry of readdirSync(legacyDir)) {
    if (SKIP_ENTRIES.has(entry)) continue
    try {
      copyTree(join(legacyDir, entry), join(newDir, entry))
      copied += 1
    } catch (err) {
      failures.push(`${entry}: ${(err as Error).message}`)
    }
  }

  const registryPath = join(newDir, 'learners.json')
  if (existsSync(registryPath)) {
    try {
      const raw = readFileSync(registryPath, 'utf8')
      const from = escapeForJson(legacyDir)
      const to = escapeForJson(newDir)
      if (raw.includes(from)) writeFileSync(registryPath, raw.split(from).join(to), 'utf8')
    } catch (err) {
      failures.push(`learners.json: ${(err as Error).message}`)
    }
  }

  return { dir: newDir, migrated: true, legacyDir, copied, failures }
}

