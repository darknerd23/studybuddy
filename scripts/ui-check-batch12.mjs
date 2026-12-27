// 界面自检（第 12 批）：练一练入口下移到「学一学」知识点行（读一读 / 记一记 / 练一练）
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

async function invoke(page, channel, payload) {
  const res = await page.evaluate(([ch, data]) => window.study.invoke(ch, data), [channel, payload])
  if (!res || !res.ok) throw new Error(`IPC ${channel} 失败：` + JSON.stringify(res && res.error))
  return res.data
}

async function prepare(page) {
  await page.waitForSelector('.child-title', { timeout: 30000 })
  const dismiss = await page.$('button:has-text("知道了")')
  if (dismiss) {
    await dismiss.click()
    await page.waitForTimeout(400)
  }
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  const pins = await page.$$('.modal .pin-input')
  if (pins.length === 2) {
    await pins[0].fill('1234')
    await pins[1].fill('1234')
    await page.click('.modal button[type=submit]')
  } else {
    await pins[0].fill('1234')
    await page.click('.modal button[type=submit]')
  }
  await page.waitForSelector('.parent-shell', { timeout: 15000 })

  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx] })
  const textbookId = imported.imported[0].id
  for (let i = 0; i < 80; i++) {
    const detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    await page.waitForTimeout(250)
  }
  await invoke(page, 'question:generate', { textbookId, count: 8 })
}

const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-batch12-'))
const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: [root], env, timeout: 60000 })
try {
  const page = await app.firstWindow({ timeout: 30000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await prepare(page)
  await page.click('.parent-side__foot button:has-text("返回学习端")')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(600)

  const labels = await page.$$eval('.child-actions .qbtn', (els) => els.map((e) => (e.textContent || '').trim()))
  console.log('home actions:', JSON.stringify(labels))
  if (labels.some((t) => t.replace(/（.*?）/g, '') === '练一练')) throw new Error('首页不应再有「练一练」入口：' + JSON.stringify(labels))
  await page.screenshot({ path: join(artifacts, 'ui12-home-no-practice-entry.png') })

  // 学一学 → 展开章节 → 知识点行的三个按钮
  await page.click('.child-actions .qbtn:has-text("读一读")')
  await page.waitForSelector('.study-screen', { timeout: 15000 })
  await page.waitForTimeout(800)
  const chapterBtn = await page.$('.study-chapter__head, .study-chapter button, .study-chapter')
  if (!chapterBtn) throw new Error('没找到章节折叠块')
  await chapterBtn.click()
  await page.waitForSelector('.study-kp', { timeout: 10000 })
  await page.waitForTimeout(500)
  const kpButtons = await page.$$eval('.study-kp row, .study-kp', (els) =>
    els
      .filter((e) => e.querySelector('.btn'))
      .slice(0, 3)
      .map((e) => Array.from(e.querySelectorAll('.btn')).map((b) => (b.textContent || '').trim()))
  )
  console.log('kp row buttons:', JSON.stringify(kpButtons))
  await page.screenshot({ path: join(artifacts, 'ui12-study-kp-buttons.png') })

  await page.click('.study-kp .btn:has-text("练一练")')
  await page.waitForSelector('.practice-qcard', { timeout: 30000 })
  await page.waitForTimeout(500)
  const counter = await page.textContent('.practice-progress, .practice-head, .practice-topbar')
  console.log('practice header:', (counter || '').replace(/\s+/g, ' ').slice(0, 80))
  await page.screenshot({ path: join(artifacts, 'ui12-practice-question.png') })
  console.log('OK: 练一练已下移到学一学知识点行')
} finally {
  await app.close().catch(() => undefined)
}
