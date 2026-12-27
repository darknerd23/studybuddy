// 用真实库副本（176 个知识点 / 3 个学段）验证安装版的「学一学」：目录、筛选、讲解、闪卡
import { cpSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'

const root = process.cwd()
const newSource = join(process.env.APPDATA, 'StudyBuddy')
const legacySource = join(process.env.APPDATA, '小学学习助手')
const source = existsSync(join(newSource, 'studybuddy.db')) ? newSource : legacySource
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-real-study-'))
cpSync(source, dataDir, {
  recursive: true,
  filter: (src) => !src.includes('backups') && !src.includes('files') && !src.includes('exports')
})
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ executablePath: process.env.SMOKE_EXE || 'D:\\studybuddy\\StudyBuddy.exe', env, timeout: 90000 })
try {
  const page = await app.firstWindow({ timeout: 60000 })
  await page.setViewportSize({ width: 1500, height: 940 })
  await page.waitForSelector('.child-title', { timeout: 60000 })
  await page.waitForTimeout(1000)
  const dismiss = await page.$('button:has-text("知道了")')
  if (dismiss) {
    await dismiss.click()
    await page.waitForTimeout(600)
  }

  await page.click('button:has-text("学一学")')
  await page.waitForSelector('.study-title', { timeout: 20000 })
  await page.waitForTimeout(700)
  const stats = (await page.textContent('.study-body .faint')) ?? ''
  console.log('overview:', stats.replace(/\s+/g, ' ').trim().slice(0, 120))
  const stageOptions = await page.$$eval('.study-body select', (els) =>
    els.map((el) => ({ value: el.value, text: el.selectedOptions[0]?.textContent ?? '' }))
  )
  console.log('filters:', JSON.stringify(stageOptions))
  console.log('chapters:', (await page.$$('.study-chapter')).length)
  await page.screenshot({ path: join(artifacts, 'installed-study-browse.png') })

  // 切到小学学段（直接设值 + 派发 change，避开原生 select 的自动化限制），再展开第一章
  await page.evaluate(() => {
    const sel = document.querySelectorAll('.study-body select')[0]
    sel.value = 'primary'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForTimeout(500)
  await page.click('.study-chapter__head')
  await page.waitForSelector('.study-kp', { timeout: 8000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'installed-study-chapters.png') })

  // 读一读（真实库没有模型配置时走本地讲解，但会走模型若可用）
  await page.click('.study-kp .btn--primary')
  await page.waitForSelector('.lesson-panel', { timeout: 180000 })
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(artifacts, 'installed-study-lesson.png') })
  const badge = (await page.textContent('.lesson-panel .badge')) ?? ''
  console.log('lesson source badge:', badge.trim())

  // 记一记
  await page.click('.lesson-panel button:has-text("记一记")')
  await page.waitForSelector('.flashcard', { timeout: 30000 })
  await page.click('.flashcard')
  await page.waitForSelector('.flashcard--revealed', { timeout: 8000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'installed-study-flashcard.png') })
  console.log('OK: 安装版学一学验证完成')
} finally {
  await app.close().catch(() => undefined)
}
