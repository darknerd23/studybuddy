import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AppInfo } from '@shared/types'
import { ModelService } from '../ai/modelService'
import { Db } from '../db/connection'
import { migrate, pendingMigrations } from '../db/migrations'
import { Logger } from '../logging/logger'
import { UnavailableOcrEngine, type OcrEngine } from '../ocr/ocrAdapter'
import { TesseractOcrEngine, ensureTessdata } from '../ocr/tesseractEngine'
import { TaskQueue } from '../queue/taskQueue'
import { AuditRepo } from '../repositories/auditRepo'
import { BackupRepo } from '../repositories/backupRepo'
import { JobRepo } from '../repositories/jobRepo'
import { KnowledgeRepo, MistakeRepo, PracticeRepo, QuestionRepo } from '../repositories/learningRepo'
import { ModelConfigRepo } from '../repositories/modelConfigRepo'
import { ReviewRepo } from '../repositories/reviewRepo'
import { SettingsRepo } from '../repositories/settingsRepo'
import { TextbookRepo } from '../repositories/textbookRepo'
import { ensureAppDirs, resolvePaths, type AppPaths } from '../security/paths'
import type { SecretStore } from '../security/secretStore'
import { BackupService } from '../services/backupService'
import { CoachService } from '../services/coachService'
import { HomeworkService } from '../services/homeworkService'
import { createDefaultImageInspector } from '../services/imageInspector'
import type { ImageInspector } from '../services/imageQuality'
import { KnowledgeService } from '../services/knowledgeService'
import { LessonService } from '../services/lessonService'
import { ParentGateService } from '../services/parentGateService'
import { PracticeService } from '../services/practiceService'
import { QuestionService } from '../services/questionService'
import { ReportService } from '../services/reportService'
import { ReviewService } from '../services/reviewService'
import { TextbookGenService } from '../services/textbookGenService'
import { TextbookService } from '../services/textbookService'
import type { AsrDriver, TtsDriver } from '../services/voiceDrivers'
import { VoiceService } from '../services/voiceService'
import { WeaknessService } from '../services/weaknessService'
import { nowIso } from '../util/helpers'

export interface AppContextOptions {
  rootDir: string
  secretStore: SecretStore
  version: string
  stage?: string
  /** 默认启用 Tesseract OCR；测试中可关闭或注入替身 */
  enableOcr?: boolean
  /** 语言包查找根目录（开发态为工程根目录） */
  appPath?: string
  consoleLog?: boolean
  queuePollMs?: number
  ocrEngine?: OcrEngine
  /** 照片质量检查器：默认使用 Electron nativeImage，测试中可注入替身 */
  imageInspector?: ImageInspector
  /** 语音驱动：默认使用 Windows SAPI（朗读/识别），测试中可注入替身 */
  voiceDrivers?: { tts?: TtsDriver; asr?: AsrDriver }
}

export interface AppContext {
  paths: AppPaths
  logger: Logger
  db: Db
  settings: SettingsRepo
  modelConfigs: ModelConfigRepo
  textbooks: TextbookRepo
  jobs: JobRepo
  backupsRepo: BackupRepo
  audit: AuditRepo
  queue: TaskQueue
  backups: BackupService
  models: ModelService
  parentGate: ParentGateService
  textbookService: TextbookService
  textbookGenService: TextbookGenService
  knowledge: KnowledgeRepo
  questions: QuestionRepo
  practiceRepo: PracticeRepo
  mistakes: MistakeRepo
  knowledgeService: KnowledgeService
  questionService: QuestionService
  practiceService: PracticeService
  reviewService: ReviewService
  reportService: ReportService
  homeworkService: HomeworkService
  weaknessService: WeaknessService
  voiceService: VoiceService
  coachService: CoachService
  lessonService: LessonService
  ocr: OcrEngine
  crashRecovered: boolean
  info(): AppInfo
  markCleanExit(): void
  close(): Promise<void>
}

/**
 * 应用上下文装配（不依赖 Electron，可在纯 Node 环境下做集成测试）。
 * 负责：目录准备 → 打开 SQLite → 迁移（升级前备份）→ 装配仓库/服务/队列 → 异常退出检测与任务恢复 → 每日备份。
 */
export async function createAppContext(opts: AppContextOptions): Promise<AppContext> {
  const paths = resolvePaths(opts.rootDir)
  ensureAppDirs(paths)
  const logger = new Logger(paths.logsDir, { version: opts.version, console: opts.consoleLog ?? true })
  const db = new Db(paths.dbPath)

  let preMigrationBackupPath: string | null = null
  if (pendingMigrations(db).length > 0 && db.userVersion > 0) {
    preMigrationBackupPath = join(
      paths.backupsDir,
      `studybuddy-pre-migration-v${db.userVersion}-${Date.now()}.db`
    )
  }
  const migrateResult = migrate(db, {
    beforeUpgrade: (_from, _to) => {
      if (preMigrationBackupPath) db.backupTo(preMigrationBackupPath)
    },
    logger
  })
  if (migrateResult.applied.length > 0) {
    logger.info('db', 'database migrated', { from: migrateResult.fromVersion, to: migrateResult.toVersion })
  }

  const settings = new SettingsRepo(db)
  const modelConfigs = new ModelConfigRepo(db)
  const textbooks = new TextbookRepo(db)
  const jobs = new JobRepo(db)
  const backupsRepo = new BackupRepo(db)
  const audit = new AuditRepo(db)

  if (preMigrationBackupPath) {
    try {
      const size = statSync(preMigrationBackupPath).size
      const checksum = createHash('sha256').update(readFileSync(preMigrationBackupPath)).digest('hex')
      backupsRepo.insert({ path: preMigrationBackupPath, size, reason: 'pre_migration', checksum })
    } catch (err) {
      logger.warn('db', 'record pre-migration backup failed', err)
    }
  }

  const queue = new TaskQueue(db, jobs, { concurrency: 2, pollMs: opts.queuePollMs ?? 250, logger })
  const backups = new BackupService({
    db,
    repo: backupsRepo,
    backupsDir: paths.backupsDir,
    logger,
    migrateAfterRestore: (d) => {
      migrate(d, { logger })
    }
  })
  const models = new ModelService({ db, repo: modelConfigs, secretStore: opts.secretStore, logger })
  const parentGate = new ParentGateService(settings)

  let ocr: OcrEngine
  if (opts.ocrEngine) {
    ocr = opts.ocrEngine
  } else if (opts.enableOcr === false) {
    ocr = new UnavailableOcrEngine()
  } else {
    try {
      const ensured = ensureTessdata(paths.tessdataDir, opts.appPath ?? process.cwd())
      if (ensured.missing.length > 0) {
        logger.warn('ocr', 'tessdata missing, OCR unavailable for', ensured.missing)
        ocr = new UnavailableOcrEngine()
      } else {
        ocr = new TesseractOcrEngine({ tessdataDir: paths.tessdataDir })
      }
    } catch (err) {
      logger.warn('ocr', 'ocr init failed, fallback to unavailable engine', err)
      ocr = new UnavailableOcrEngine()
    }
  }

  const textbookService = new TextbookService({
    db,
    textbooks,
    jobs,
    queue,
    backups,
    audit,
    modelService: models,
    ocr,
    logger,
    textbooksDir: paths.textbooksDir
  })
  textbookService.registerQueueHandler()
  const textbookGenService = new TextbookGenService({ db, textbooks, jobs, queue, models, logger })
  textbookGenService.registerQueueHandler()

  // 阶段 2：知识图谱、出题与服务
  const knowledge = new KnowledgeRepo(db)
  const questions = new QuestionRepo(db)
  const practiceRepo = new PracticeRepo(db)
  const mistakes = new MistakeRepo(db)
  const reviewRepo = new ReviewRepo(db)
  const questionService = new QuestionService({ db, knowledge, questions, textbooks, models, audit, logger })
  const knowledgeService = new KnowledgeService({ knowledge, questions })
  const reviewService = new ReviewService({ db, mistakes, questions, knowledge, review: reviewRepo })
  const practiceService = new PracticeService({
    db,
    knowledge,
    questions,
    practice: practiceRepo,
    mistakes,
    textbooks,
    questionService,
    review: reviewService,
    models,
    audit,
    logger
  })
  const reportService = new ReportService({ db, knowledge, models, logger })

  // 阶段 4：作业照片分析（本地质量检测 + OCR + 结构化 + 管理员审核）与 7/30/90 天薄弱点
  const homeworkService = new HomeworkService({
    db,
    knowledge,
    mistakes,
    models,
    settings,
    review: reviewService,
    queue,
    ocr,
    inspector: opts.imageInspector ?? createDefaultImageInspector(),
    homeworkDir: paths.homeworkDir,
    audit,
    logger
  })
  homeworkService.registerQueueHandler(queue)
  const weaknessService = new WeaknessService({ db, knowledge })
  // 答题页追问边栏：苏格拉底式引导，不直接给答案
  const coachService = new CoachService({ db, questions, knowledge, models, logger })
  const lessonService = new LessonService({ db, knowledge, textbooks, models, logger })
  // 阶段 5：语音朗读（SAPI）与按住说话识别（失败回退键盘/鼠标）；不开启摄像头与后台语音唤醒
  const voiceService = new VoiceService({ ...opts.voiceDrivers, logger })

  // 异常退出检测：上次会话未正常写入 clean 即视为异常退出
  const prevRunState = settings.get<string>('app.run_state', 'clean')
  const crashRecovered = prevRunState === 'running'
  settings.set('app.run_state', 'running')
  settings.set('app.run_started_at', nowIso())
  const interrupted = jobs.resetInterrupted()
  if (crashRecovered) {
    logger.warn('app', 'previous session exited abnormally, recovered interrupted jobs', { interrupted })
  }

  queue.start()
  try {
    backups.maybeDaily()
  } catch (err) {
    logger.warn('backup', 'daily backup failed', err)
  }

  let closed = false
  const ctx: AppContext = {
    paths,
    logger,
    db,
    settings,
    modelConfigs,
    textbooks,
    jobs,
    backupsRepo,
    audit,
    queue,
    backups,
    models,
    parentGate,
    textbookService,
    textbookGenService,
    knowledge,
    questions,
    practiceRepo,
    mistakes,
    knowledgeService,
    questionService,
    practiceService,
    reviewService,
    reportService,
    homeworkService,
    weaknessService,
    voiceService,
    coachService,
    lessonService,
    ocr,
    crashRecovered,
    info(): AppInfo {
      return {
        name: 'StudyBuddy',
        version: opts.version,
        stage: opts.stage ?? '阶段 5',
        platform: process.platform,
        dataDir: paths.rootDir,
        dbPath: paths.dbPath,
        crashRecovered,
        aiAvailable: models.isAvailable(),
        encryptionAvailable: opts.secretStore.available()
      }
    },
    markCleanExit(): void {
      try {
        settings.set('app.run_state', 'clean')
        settings.set('app.last_exit_at', nowIso())
      } catch (err) {
        logger.warn('app', 'mark clean exit failed', err)
      }
    },
    async close(): Promise<void> {
      if (closed) return
      closed = true
      queue.stop()
      try {
        await voiceService.dispose()
      } catch {
        // 忽略语音资源释放异常
      }
      try {
        await ocr.terminate()
      } catch {
        // 忽略 OCR 关闭异常
      }
      db.close()
    }
  }
  return ctx
}

