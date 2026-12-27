import { copyFileSync, existsSync, unlinkSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export type SqlParam = string | number | bigint | null | Uint8Array

export interface RunResult {
  changes: number
  lastInsertRowid: number
}

/**
 * SQLite 轻封装（基于 Electron / Node 内置 node:sqlite，无原生编译依赖）。
 * 统一开启 WAL、外键、忙等待，并提供事务、在线备份与从备份文件重新打开的能力。
 */
export class Db {
  private _raw: DatabaseSync
  private txDepth = 0
  private readonly memoryMode: boolean

  constructor(
    public readonly file: string,
    opts: { memory?: boolean } = {}
  ) {
    this.memoryMode = !!opts.memory
    this._raw = new DatabaseSync(this.memoryMode ? ':memory:' : file)
    this.applyPragmas()
  }

  private applyPragmas(): void {
    this._raw.exec('PRAGMA journal_mode = WAL')
    this._raw.exec('PRAGMA synchronous = NORMAL')
    this._raw.exec('PRAGMA foreign_keys = ON')
    this._raw.exec('PRAGMA busy_timeout = 5000')
  }

  /** 底层连接（重新打开后会指向新连接，调用方不要长期缓存） */
  get raw(): DatabaseSync {
    return this._raw
  }

  exec(sql: string): void {
    this._raw.exec(sql)
  }

  run(sql: string, ...params: SqlParam[]): RunResult {
    const res = this._raw.prepare(sql).run(...params)
    return {
      changes: Number(res.changes),
      lastInsertRowid: Number(res.lastInsertRowid)
    }
  }

  get<T>(sql: string, ...params: SqlParam[]): T | undefined {
    const row = this._raw.prepare(sql).get(...params)
    return row as T | undefined
  }

  all<T>(sql: string, ...params: SqlParam[]): T[] {
    return this._raw.prepare(sql).all(...params) as T[]
  }

  /** 事务：外层使用 BEGIN IMMEDIATE，嵌套使用 SAVEPOINT；异常自动回滚 */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const sp = `sp_${this.txDepth}`
      this.raw.exec(`SAVEPOINT ${sp}`)
      this.txDepth++
      try {
        const result = fn()
        this.raw.exec(`RELEASE ${sp}`)
        return result
      } catch (err) {
        try {
          this.raw.exec(`ROLLBACK TO ${sp}`)
          this.raw.exec(`RELEASE ${sp}`)
        } catch {
          // 忽略回滚失败
        }
        throw err
      } finally {
        this.txDepth--
      }
    }
    this.raw.exec('BEGIN IMMEDIATE')
    this.txDepth = 1
    try {
      const result = fn()
      this.raw.exec('COMMIT')
      return result
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK')
      } catch {
        // 忽略回滚失败
      }
      throw err
    } finally {
      this.txDepth = 0
    }
  }

  get inTransaction(): boolean {
    return this.txDepth > 0
  }

  /** 在线备份：VACUUM INTO 生成一致性快照（目标文件必须不存在） */
  backupTo(destPath: string): void {
    if (this.txDepth > 0) throw new Error('事务进行中不能备份')
    const escaped = destPath.replace(/'/g, "''")
    this.raw.exec(`VACUUM INTO '${escaped}'`)
  }

  get userVersion(): number {
    const row = this.raw.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
    return Number(row?.user_version ?? 0)
  }

  set userVersion(v: number) {
    this.raw.exec(`PRAGMA user_version = ${Math.trunc(v)}`)
  }

  journalMode(): string {
    const row = this.raw.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined
    return String(row?.journal_mode ?? '')
  }

  close(): void {
    try {
      this._raw.close()
    } catch {
      // 已关闭
    }
  }

  /**
   * 用指定 SQLite 文件替换当前数据库并重新打开（恢复备份用）。
   * 调用方必须保证当前没有事务在进行，且没有后台任务在写入。
   */
  reopenFrom(sourceFile: string): void {
    if (this.memoryMode) throw new Error('内存数据库不支持从备份恢复')
    if (this.txDepth > 0) throw new Error('事务进行中不能恢复数据')
    try {
      this._raw.close()
    } catch {
      // 忽略已关闭
    }
    for (const suffix of ['-wal', '-shm']) {
      try {
        const side = `${this.file}${suffix}`
        if (existsSync(side)) unlinkSync(side)
      } catch {
        // 忽略残留文件清理失败
      }
    }
    copyFileSync(sourceFile, this.file)
    this._raw = new DatabaseSync(this.file)
    this.applyPragmas()
  }
}