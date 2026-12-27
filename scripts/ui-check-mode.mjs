// 界面自检（第 2 批）：三档界面模式（小朋友 / 自学）与答题页追问边栏
// 用法：node scripts/ui-check-mode.mjs  【需先 npm run build】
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

/** 走一遍：启动 → 设家长密码 → 导入教材 → 等解析 → 生成题目 */
async function prepare(page, meta) {
  await page.waitForSelector('.child-title', { timeout: 30000 })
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

  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx], ...(meta ?? {}) })
  const textbookId = imported.imported[0].id
  for (let i = 0; i < 80; i++) {
    const detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    if (detail.textbook.parseStatus === 'failed') throw new Error('教材解析失败')
    await page.waitForTimeout(250)
  }

  // 生成一批题目（无模型时走模板兜底，足够验证答题页与追问边栏）
  await page.click('.parent-nav a[href="#/parent/questions"]')
  await page.waitForSelector('.page-title', { timeout: 8000 })
  await page.click('button:has-text("生成练习题")')
  await page.waitForSelector('.modal .modal-title', { timeout: 8000 })
  await page.click('.modal button:has-text("开始生成")')
  await page.waitForSelector('.qreview-card', { timeout: 20000 })
}

function launch(dataDir) {
  const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({ args: [root], env, timeout: 60000 })
}

async function kidScenario() {
  const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-mode-kid-'))
  const app = await launch(dataDir)
  try {
    const page = await app.firstWindow({ timeout: 30000 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await prepare(page)
    await page.click('.parent-side__foot button:has-text("返回学习端")')
    await page.waitForSelector('.child-title', { timeout: 10000 })
    await page.waitForTimeout(400)
    const bodyMode = await page.evaluate(() => document.documentElement.dataset.uiMode)
    console.log('kid scenario mode =', bodyMode)
    if (bodyMode !== 'kid') throw new Error('小学教材应为小朋友界面，实际：' + bodyMode)
    await page.screenshot({ path: join(artifacts, 'ui-mode-kid-home.png') })

    // 答题页 + 追问边栏
    await page.click('.child-actions .qbtn:has-text("练一练")')
    await page.waitForSelector('.practice-start', { timeout: 10000 })
    await page.click('.practice-start .qbtn:has-text("开始练一练")')
    await page.waitForSelector('.practice-qcard', { timeout: 20000 })
    await page.waitForSelector('.coach-input textarea', { timeout: 8000 })
    const ta = await page.$('.coach-input textarea')
    await ta.fill('直接告诉我正确答案')
    await page.click('.coach-input .btn--primary')
    await page.waitForSelector('.coach-msg--assistant .coach-bubble', { timeout: 15000 })
    const firstReply = await page.textContent('.coach-msg--assistant .coach-bubble')
    const note = await page.$('.coach-note')
    const noteText = note ? await note.textContent() : ''
    console.log('blocked reply:', firstReply.slice(0, 60))
    console.log('coach note:', noteText)
    if (/正确答案是|正确选项是/.test(firstReply)) throw new Error('教练泄露了答案：' + firstReply)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(artifacts, 'ui-coach-kid-blocked.png') })

    // 再问一次正常问题（无模型 → 离线引导）
    await ta.fill('我第一步不知道从哪下手')
    await page.click('.coach-input .btn--primary')
    await page.waitForTimeout(2500)
    await page.screenshot({ path: join(artifacts, 'ui-coach-kid-offline.png') })
  } finally {
    await app.close().catch(() => undefined)
  }
}

async function adultScenario() {
  const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-mode-adult-'))
  const app = await launch(dataDir)
  try {
    const page = await app.firstWindow({ timeout: 30000 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await prepare(page, { stage: 'graduate', grade: 1, subject: '机器学习' })
    await page.click('.parent-side__foot button:has-text("返回学习端")')
    await page.waitForSelector('.child-title', { timeout: 10000 })
    await page.waitForTimeout(500)
    const bodyMode = await page.evaluate(() => document.documentElement.dataset.uiMode)
    const title = await page.textContent('.child-title')
    console.log('adult scenario mode =', bodyMode, '| title =', title)
    if (bodyMode !== 'adult') throw new Error('研究生教材应为自学界面，实际：' + bodyMode)
    await page.screenshot({ path: join(artifacts, 'ui-mode-adult-home.png') })

    await page.click('.child-actions .qbtn:has-text("练一练")')
    await page.waitForSelector('.practice-start', { timeout: 10000 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(artifacts, 'ui-mode-adult-start.png') })
    await page.click('.practice-start .qbtn:has-text("开始练一练")')
    await page.waitForSelector('.practice-qcard', { timeout: 20000 })
    await page.waitForSelector('.coach-input textarea', { timeout: 8000 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(artifacts, 'ui-mode-adult-question-coach.png') })
  } finally {
    await app.close().catch(() => undefined)
  }
}

await kidScenario()
await adultScenario()
console.log('UI MODE CHECK PASS')
