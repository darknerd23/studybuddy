import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, shell } from 'electron'
import { EVENTS } from '@shared/ipc'
import { createAppContext, type AppContext } from './app/context'
import { migrateLegacyUserData } from './app/dataMigration'
import { ProfileService } from './app/profiles'
import { registerIpcHandlers } from './ipc/register'
import { DpapiSecretStore } from './security/dpapiSecretStore'

let mainWindow: BrowserWindow | null = null
let ctx: AppContext | null = null
let cleanedUp = false

const APP_NAME = 'StudyBuddy'
app.setName(APP_NAME)
app.setAppUserModelId('com.studybuddy.desktop')

// 允许通过环境变量指定数据目录（用于自动化冒烟测试与便携使用）
const customDataDir = process.env['STUDYBUDDY_DATA_DIR']
if (customDataDir) {
  app.setPath('userData', customDataDir)
} else {
  // 改名后数据目录也随之变化：把旧版「小学学习助手」目录里的教材、错题、进度自动搬过来
  const migration = migrateLegacyUserData(app.getPath('appData'), APP_NAME)
  app.setPath('userData', migration.dir)
  if (migration.migrated) {
    console.log(`[data] migrated from ${migration.legacyDir} to ${migration.dir} (${migration.copied} entries)`)
    if (migration.failures.length > 0) console.warn('[data] migration partial failures', migration.failures)
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  process.on('uncaughtException', (err) => {
    if (ctx) ctx.logger.error('process', 'uncaughtException', err)
    else console.error('[uncaughtException]', err)
  })
  process.on('unhandledRejection', (reason) => {
    if (ctx) ctx.logger.error('process', 'unhandledRejection', reason)
    else console.error('[unhandledRejection]', reason)
  })

  app.whenReady().then(bootstrap).catch((err) => {
    console.error('bootstrap failed', err)
    dialog.showErrorBox('启动失败', '应用初始化失败，请重新启动。')
    app.quit()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    if (cleanedUp) return
    cleanedUp = true
    try {
      ctx?.markCleanExit()
    } catch {
      // 忽略写入失败
    }
    void ctx?.close()
  })
}

async function bootstrap(): Promise<void> {
  Menu.setApplicationMenu(null)

  // 学习者档案：每个学习者使用独立的数据目录，先确定当前学习者再初始化数据库
  const baseDir = app.getPath('userData')
  const bootstrapProfiles = new ProfileService(baseDir)

  try {
    ctx = await createAppContext({
      rootDir: bootstrapProfiles.activeDir(),
      secretStore: new DpapiSecretStore(),
      version: app.getVersion(),
      stage: '阶段 12',
      appPath: app.getAppPath(),
      consoleLog: !app.isPackaged
    })
  } catch (err) {
    ctx?.logger.error('app', 'context init failed', err)
    dialog.showErrorBox('启动失败', '无法初始化本地数据，请检查磁盘空间后重新启动应用。')
    app.quit()
    return
  }

  const profiles = new ProfileService(baseDir, ctx.logger)

  ctx.queue.onUpdate((job) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(EVENTS.jobUpdate, job)
    }
  })

  registerIpcHandlers({
    ctx,
    dialog,
    shell,
    getWindow: () => mainWindow,
    profiles,
    relaunchApp: () => {
      cleanedUp = true
      try {
        ctx?.markCleanExit()
      } catch {
        // 忽略写入失败
      }
      const closing = ctx?.close() ?? Promise.resolve()
      void closing.finally(() => {
        app.relaunch()
        app.exit(0)
      })
    },
    onSharedSettingsChanged: () => {
      try {
        profiles.syncSharedFromActive()
      } catch (err) {
        ctx?.logger.warn('profile', 'sync shared settings failed', err)
      }
    }
  })

  mainWindow = createWindow()
  mainWindow.setTitle(`StudyBuddy · ${profiles.active().name}`)
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#eef6ff',
    title: 'StudyBuddy',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  // 开发态允许 F12 / Ctrl+Shift+I 打开调试工具；打包后禁用
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_event, input) => {
      const isF12 = input.key === 'F12'
      const isInspect = input.control && input.shift && input.key.toLowerCase() === 'i'
      if (isF12 || isInspect) win.webContents.toggleDevTools()
    })
  }

  // 外部链接不允许在应用内打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServerUrl) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

