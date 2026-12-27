// 用真实数据（复制到临时目录，不动原库）验证安装版：迁移到 005 后能正常启动、知识点与今日任务正常
import { copyFileSync, existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron } from 'playwright'

const root = process.cwd()
const newSource = join(process.env.APPDATA, 'StudyBuddy')
const legacySource = join(process.env.APPDATA, '小学学习助手')
const source = existsSync(join(newSource, 'studybuddy.db')) ? newSource : legacySource
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-real-'))
copyFileSync(join(source, 'studybuddy.db'), join(dataDir, 'studybuddy.db'))
console.log('copied db ->', dataDir)

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ executablePath: process.env.SMOKE_EXE || 'D:\\studybuddy\\StudyBuddy.exe', env, timeout: 90000 })
try {
  const page = await app.firstWindow({ timeout: 60000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForSelector('.child-title', { timeout: 60000 })
  await page.waitForTimeout(1200)
  // 上次是强杀退出的，会有「异常退出恢复」提示；先关掉再截图，画面才干净
  const dismiss = await page.$('button:has-text("知道了")')
  if (dismiss) {
    await dismiss.click()
    await page.waitForTimeout(800)
  }
  const home = await page.evaluate(async () => {
    const res = await window.study.invoke('practice:home', undefined)
    return res && res.ok ? res.data : res
  })
  console.log(
    'kpCount:',
    home?.kpCount,
    '| mastered:',
    home?.masteredKps,
    '| focus:',
    home?.focusKpCount,
    '| dueReview:',
    home?.dueReviewCount,
    '| mistakes:',
    home?.mistakeCount,
    '| activeSession:',
    home?.activeSession ? 'yes' : 'no'
  )
  const focus = await page.$('.focus-card')
  console.log('focus card:', focus ? 'shown' : 'hidden')
  await page.screenshot({ path: join(root, 'artifacts', 'installed-boot.png') })
} finally {
  await app.close().catch(() => undefined)
}

const db = new DatabaseSync(join(dataDir, 'studybuddy.db'), { readOnly: true })
console.log('user_version:', db.prepare('PRAGMA user_version').get()?.user_version)
console.log('stages:', JSON.stringify(db.prepare('SELECT stage, COUNT(*) AS c FROM textbook GROUP BY stage').all()))
console.log('kp stages:', JSON.stringify(db.prepare('SELECT stage, COUNT(*) AS c FROM knowledge_point GROUP BY stage').all()))
db.close()
console.log('backups:', existsSync(join(dataDir, 'backups')) ? readdirSync(join(dataDir, 'backups')).length : 0)


