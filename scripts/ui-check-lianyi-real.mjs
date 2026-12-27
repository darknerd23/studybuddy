// 安装版验证：学一学知识点行的「练一练」入口（真实库副本）
import { cpSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'

const root = process.cwd()
const source = join(process.env.APPDATA, 'StudyBuddy')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-real-lianyi-'))
cpSync(source, dataDir, {
  recursive: true,
  filter: (src) => !src.includes('backups') && !src.includes('files') && !src.includes('exports')
})
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({
  executablePath: process.env.SMOKE_EXE || 'D:\\studybuddy\\StudyBuddy.exe',
  env,
  timeout: 90000
})
try {
  const page = await app.firstWindow({ timeout: 60000 })
  await page.setViewportSize({ width: 1500, height: 940 })
  await page.waitForSelector('.child-title', { timeout: 60000 })
  await page.waitForTimeout(1200)
  const dismiss = await page.$('button:has-text("知道了")')
  if (dismiss) {
    await dismiss.click()
    await page.waitForTimeout(600)
  }
  const info = await page.evaluate(async () => {
    const res = await window.study.invoke('app:info', undefined)
    return res && res.ok ? res.data : res
  })
  console.log('installed version:', info?.version, '| stage:', info?.stage)

  const homeLabels = await page.$$eval('.child-actions .qbtn', (els) => els.map((e) => (e.textContent || '').trim()))
  console.log('home actions:', JSON.stringify(homeLabels))
  if (homeLabels.some((t) => t.replace(/（.*?）/g, '') === '练一练')) throw new Error('首页仍有练一练入口')

  await page.evaluate(() => {
    window.location.hash = '#/study'
  })
  await page.waitForSelector('.study-chapter__head', { timeout: 30000 })
  await page.click('.study-chapter__head')
  await page.waitForSelector('.study-kp', { timeout: 20000 })
  await page.waitForTimeout(700)
  const rows = await page.$$eval('.study-kp', (els) =>
    els.slice(0, 3).map((e) => ({
      kp: (e.querySelector('.study-kp__name')?.textContent || '').trim(),
      buttons: Array.from(e.querySelectorAll('.btn')).map((b) => (b.textContent || '').trim())
    }))
  )
  console.log('rows:', JSON.stringify(rows))
  await page.screenshot({ path: join(artifacts, 'installed-study-kp-lianyi.png') })

  await page.click('.study-kp .btn:has-text("练一练")')
  await page.waitForSelector('.practice-qcard', { timeout: 40000 })
  await page.waitForTimeout(600)
  const head = await page.textContent('.practice-progress, .practice-head, .practice-topbar')
  console.log('practice header:', (head || '').replace(/\s+/g, ' ').slice(0, 80))
  await page.screenshot({ path: join(artifacts, 'installed-lianyi-question.png') })
  console.log('OK: 安装版练一练入口验证完成')
} finally {
  await app.close().catch(() => undefined)
}
