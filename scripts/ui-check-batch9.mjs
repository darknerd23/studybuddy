// 界面自检（第 9 阶段）：一键自动出题 / 批量选择与删除 / 教练常驻右侧 / 进度章节切换 / 回收站永久删除
// 用法：node scripts/ui-check-batch9.mjs 【需先 npm run build】
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-ui9-'))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: [root], env, timeout: 60000 })

async function invoke(page, channel, payload) {
  const res = await page.evaluate(([ch, data]) => window.study.invoke(ch, data), [channel, payload])
  if (!res || !res.ok) throw new Error(`IPC ${channel} 失败：` + JSON.stringify(res && res.error))
  return res.data
}

try {
  const page = await app.firstWindow({ timeout: 30000 })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.waitForSelector('.child-title', { timeout: 30000 })

  // 管理密码（首次设置）
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  const pins = await page.$$('.modal .pin-input')
  await pins[0].fill('1234')
  await pins[1].fill('1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })

  // 导入教材并等解析
  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx] })
  const textbookId = imported.imported[0].id
  for (let i = 0; i < 80; i++) {
    const detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    await page.waitForTimeout(250)
  }

  // 1) 题目审核：一键自动出题入口 + 编排说明弹窗
  await page.click('.parent-nav a[href="#/parent/questions"]')
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(artifacts, 'ui9-question-review-empty.png') })
  await page.click('button:has-text("一键自动出题")')
  await page.waitForSelector('.modal .modal-title', { timeout: 5000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui9-auto-generate-modal.png') })

  // 题量 40 道，开始编排，等结果
  await page.click('.modal button:has-text("40 道")')
  await page.click('.modal button:has-text("开始自动编排")')
  await page.waitForSelector('.modal .auto-result', { timeout: 180000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(artifacts, 'ui9-auto-generate-result.png') })
  const resultText = (await page.textContent('.modal .auto-result')) ?? ''
  console.log('auto result:', resultText.replace(/\s+/g, ' ').slice(0, 160))
  await page.click('.modal button:has-text("完成")')
  await page.waitForTimeout(600)

  // 2) 批量选择：只选待审核 → 出现批量操作条
  await page.click('label:has-text("全选当前列表") input')
  await page.waitForSelector('.selection-bar', { timeout: 5000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui9-batch-selection.png') })
  await page.click('.selection-bar button:has-text("批量通过审核")')
  await page.waitForTimeout(800)
  console.log('after bulk approve, selected text:', (await page.textContent('.card--tight .row:has-text("已选")').catch(() => ''))?.trim() ?? '')

  // 3) 教材库：回收站永久删除入口
  await page.click('.parent-nav a[href="#/parent/textbooks"]')
  await page.waitForSelector('.tb-card', { timeout: 10000 })
  const tbId = textbookId
  await page.evaluate(async (id) => {
    const res = await window.study.invoke('textbook:delete', { id })
    if (!res || !res.ok) throw new Error('textbook:delete 失败')
    window.dispatchEvent(new CustomEvent('tb-reload'))
  }, tbId)
  // 切走再切回来，让教材库重新拉列表（回收站里出现这本教材）
  await page.click('.parent-nav a[href="#/parent/questions"]')
  await page.waitForTimeout(500)
  await page.click('.parent-nav a[href="#/parent/textbooks"]')
  await page.waitForSelector('.tb-card, .section-title', { timeout: 15000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(artifacts, 'ui9-textbook-recycle-bin.png') })
  const purgeBtn = await page.$('button:has-text("永久删除")')
  console.log('purge button:', purgeBtn ? 'shown' : 'hidden')
  // 还原，后面还要用这本教材练题
  await page.click('button:has-text("恢复")')
  await page.waitForTimeout(800)

  // 4) 学习端：换进度 / 章节 + 常驻教练边栏
  await page.click('.parent-side__foot button:has-text("返回学习端")')
  await page.waitForSelector('.child-title', { timeout: 15000 })
  await page.waitForTimeout(600)
  await page.click('.child-actions .qbtn:has-text("开始")')
  await page.waitForTimeout(1200)
  const startBtn = await page.$('.practice-start .qbtn:has-text("开始")')
  if (startBtn) {
    await startBtn.click()
  }
  await page.waitForSelector('.practice-qcard', { timeout: 20000 })
  await page.waitForTimeout(800)
  const docked = await page.$('.coach-panel--docked.coach-panel--open')
  console.log('docked coach panel:', docked ? 'shown' : 'hidden')
  await page.screenshot({ path: join(artifacts, 'ui9-practice-coach-docked.png') })

  await page.click('button:has-text("换进度 / 章节"), button:has-text("换个内容")')
  await page.waitForSelector('.jump-item', { timeout: 8000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui9-jump-chapters.png') })
  await page.click('.jump-item >> nth=0')
  await page.waitForTimeout(1500)
  await page.waitForSelector('.practice-qcard', { timeout: 20000 })
  console.log('jump to chapter: ok')

  console.log('UI CHECK PASS')
} catch (err) {
  console.error('UI CHECK FAIL:', err)
  try {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(artifacts, 'ui9-check-failure.png') })
    console.error('page text:', (await page.evaluate(() => document.body.innerText)).slice(0, 1200))
  } catch {
    // 忽略
  }
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
