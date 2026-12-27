// 界面自检（第 10 阶段）：学一学（读一读讲解 / 记一记闪卡）+ 首页入口
// 用法：node scripts/ui-check-batch10.mjs 【需先 npm run build】
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-ui10-'))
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

  // 1) 首页：出现「读一读·记一记」入口
  await page.evaluate(() => {
    window.location.hash = '#/'
  })
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(artifacts, 'ui10-home-study-entry.png') })

  // 2) 学一学目录：学段/年级/科目筛选 + 章节折叠
  await page.click('button:has-text("读一读·记一记")')
  await page.waitForSelector('.study-title', { timeout: 15000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(artifacts, 'ui10-study-browse.png') })

  await page.click('.study-chapter__head')
  await page.waitForSelector('.study-kp', { timeout: 8000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'ui10-study-chapters.png') })

  // 3) 读一读：讲解面板
  await page.click('.study-kp .btn--primary')
  await page.waitForSelector('.lesson-panel', { timeout: 120000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(artifacts, 'ui10-lesson-panel.png') })
  const summary = (await page.textContent('.lesson-summary')) ?? ''
  console.log('lesson summary:', summary.replace(/\s+/g, ' ').slice(0, 80))

  // 4) 记一记：闪卡（先遮答案，再翻面）
  await page.click('.lesson-panel button:has-text("记一记")')
  await page.waitForSelector('.flashcard', { timeout: 20000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui10-flashcard-front.png') })

  await page.click('.flashcard')
  await page.waitForSelector('.flashcard--revealed', { timeout: 5000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'ui10-flashcard-back.png') })

  // 5) 全部评一遍，看到本轮完成
  for (let i = 0; i < 30; i++) {
    if (await page.$('.study-done')) break
    await page.click('button:has-text("记住了")')
    await page.waitForTimeout(350)
    if (await page.$('.flashcard:not(.flashcard--revealed)')) continue
  }
  await page.waitForSelector('.study-done', { timeout: 15000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui10-flashcard-done.png') })

  // 6) 到期卡片在首页/目录里的计数
  await page.click('button:has-text("去读新的知识点")')
  await page.waitForSelector('.study-title', { timeout: 10000 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(artifacts, 'ui10-study-after-review.png') })

  console.log('OK: 学一学 截图已生成')
} finally {
  await app.close()
}
