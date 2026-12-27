import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export interface AppPaths {
  rootDir: string
  dbPath: string
  filesDir: string
  textbooksDir: string
  homeworkDir: string
  backupsDir: string
  logsDir: string
  exportsDir: string
  tessdataDir: string
}

export function resolvePaths(rootDir: string): AppPaths {
  const filesDir = join(rootDir, 'files')
  return {
    rootDir,
    dbPath: join(rootDir, 'studybuddy.db'),
    filesDir,
    textbooksDir: join(filesDir, 'textbooks'),
    homeworkDir: join(filesDir, 'homework'),
    backupsDir: join(rootDir, 'backups'),
    logsDir: join(rootDir, 'logs'),
    exportsDir: join(rootDir, 'exports'),
    tessdataDir: join(rootDir, 'tessdata')
  }
}

export function ensureAppDirs(paths: AppPaths): void {
  for (const dir of [
    paths.rootDir,
    paths.filesDir,
    paths.textbooksDir,
    paths.homeworkDir,
    paths.backupsDir,
    paths.logsDir,
    paths.exportsDir,
    paths.tessdataDir
  ]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}