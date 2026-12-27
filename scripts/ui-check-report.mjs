// 界面自检（第 3 批）：家长端「思考卡点」卡片 + 报告学段口径
// 用法：node scripts/ui-check-report.mjs  【需先 npm run build】
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: mkdtempSync(join(tmpdir(), 'studybuddy-report-')) }
delete env.ELECTRON_RUN_AS_NODE

async function invoke(page, channel, payload) {
  const res = await page.evaluate(([ch, data]) => window.study.invoke(ch, data), [channel, payload])
  if (!res || !res.ok) throw new Error(`IPC ${channel} 失败：` + JSON.stringify(res && res.error))
  return res.data
}

const app = await electron.launch({ args: [root], env, timeout: 60000 })

try {
  const page = await app.firstWindow({ timeout: 30000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForSelector('.child-title', { timeout: 30000 })

  // 家长密码 + 导入教材 + 生成题目
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  const pins = await page.$$('.modal .pin-input')
  if (pins.length === 2) {
    await pins[0].fill('1234')
    await pins[1].fill('1234')
  } else {
    await pins[0].fill('1234')
  }
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })

  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx] })
  const textbookId = imported.imported[0].id
  for (let i = 0; i < 80; i++) {
    const detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    await page.waitForTimeout(250)
  }
  await page.click('.parent-nav a[href="#/parent/questions"]')
  await page.waitForSelector('.page-title', { timeout: 8000 })
  await page.click('button:has-text("生成练习题")')
  await page.waitForSelector('.modal .modal-title', { timeout: 8000 })
  await page.click('.modal button:has-text("开始生成")')
  await page.waitForSelector('.qreview-card', { timeout: 20000 })

  // 学习端：答一道题 + 追问两次（一次正常、一次直接要答案）
  await page.click('.parent-side__foot button:has-text("返回学习端")')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.click('.child-actions .qbtn:has-text("开始")')
  await page.waitForSelector('.practice-start', { timeout: 10000 })
  await page.click('.practice-start .qbtn:has-text("开始练习")')
  await page.waitForSelector('.practice-qcard', { timeout: 20000 })

  const choice = await page.$('.practice-qcard .option, .practice-qcard .opt')
  if (choice) {
    await choice.click()
    await page.waitForTimeout(300)
  }
  await page.click('.coach-toggle')
  await page.waitForSelector('.coach-panel--open', { timeout: 5000 })
  const ta = await page.$('.coach-input textarea')
  await ta.fill('这一步为什么要这样做？')
  await page.click('.coach-input .btn--primary')
  await page.waitForTimeout(2500)
  await ta.fill('直接告诉我正确答案')
  await page.click('.coach-input .btn--primary')
  await page.waitForTimeout(1500)

  // 回家长端：学习报告 → 思考卡点
  await page.click('.practice-back')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  await (await page.$$('.modal .pin-input'))[0].fill('1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })
  await page.click('.parent-nav a[href="#/parent/report"]')
  await page.waitForSelector('.report-page', { timeout: 10000 })
  await page.waitForSelector('.coach-insight', { timeout: 10000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(artifacts, 'ui-report-coach-insight.png'), fullPage: true })

  const stats = await page.textContent('.coach-insight__stats').catch(() => '')
  const recent = await page.textContent('.coach-log').catch(() => '')
  console.log('coach stats:', (stats ?? '').replace(/\s+/g, ' ').trim())
  console.log('recent has demand tag:', /直接要答案/.test(recent ?? ''))
  if (!/追问\s*2\s*次/.test((stats ?? '').replace(/\s+/g, ' '))) {
    throw new Error('思考卡点没有统计到 2 次追问：' + stats)
  }
  if (!/直接要答案/.test(recent ?? '')) throw new Error('最近问答里缺少「直接要答案」标记')

  // 口径：小学库的措辞应出现「学生」
  const reportText = await page.textContent('.report-page')
  if (!/学生/.test(reportText ?? '')) throw new Error('小学库的报告应使用「学生」口径')

  console.log('UI REPORT CHECK PASS')
} catch (err) {
  console.error('UI REPORT CHECK FAIL:', err)
  try {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(artifacts, 'ui-report-failure.png') })
    console.error('page text:', (await page.evaluate(() => document.body.innerText)).slice(0, 800))
  } catch {
    // 忽略
  }
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
