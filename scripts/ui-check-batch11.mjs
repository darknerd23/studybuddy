// 界面自检（第 11 阶段）：错题本按知识点聚类 + 报告每周对比
// 用法：node scripts/ui-check-batch11.mjs 【需先 npm run build】
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-ui11-'))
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
  await page.setViewportSize({ width: 1600, height: 980 })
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

  // 造错题：开一组题，前 4 题故意答错
  const session = await invoke(page, 'practice:start', { mode: 'practice', count: 8 })
  const seen = new Set()
  for (const q of session.questions) {
    if (seen.has(q.id)) continue
    seen.add(q.id)
    await invoke(page, 'practice:answer', { sessionId: session.session.id, questionId: q.id, answerText: '__故意写错__' })
    if (seen.size >= 4) break
  }

  // 1) 错题本：按知识点聚类
  await page.evaluate(() => {
    window.location.hash = '#/mistakes'
  })
  await page.waitForSelector('.mistake-groups, .mistake-group', { timeout: 15000 })
  await page.waitForTimeout(600)
  const groups = await page.$$eval('.mistake-group', (els) =>
    els.map((el) => ({
      kp: el.querySelector('.badge--lilac')?.textContent,
      stem: el.querySelector('.mistake-group__stem')?.textContent?.slice(0, 30)
    }))
  )
  console.log('groups:', JSON.stringify(groups))
  await page.screenshot({ path: join(artifacts, 'ui11-mistakes-grouped.png') })

  // 2) 看这一类的错题（按题目视图 + 只筛这个知识点）
  await page.click('.mistake-group button:has-text("看这一类的错题")')
  await page.waitForSelector('.mistake-card', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui11-mistakes-single-kp.png') })

  // 3) 复习这一类 → 进入答题页
  await page.click('.filter-chip:has-text("按知识点")')
  await page.waitForSelector('.mistake-group', { timeout: 10000 })
  await page.click('.mistake-group button:has-text("复习这一类")')
  await page.waitForSelector('.qcard, .practice-screen', { timeout: 60000 })
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(artifacts, 'ui11-mistakes-review-session.png') })

  // 4) 报告：每周对比
  await page.evaluate(() => {
    window.location.hash = '#/'
  })
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 10000 })
  await page.fill('.modal .pin-input', '1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })
  await page.click('.parent-nav a[href="#/parent/report"]')
  await page.waitForSelector('.week-chart, .week-table', { timeout: 30000 })
  await page.waitForTimeout(1200)
  const note = (await page.textContent('.week-note')) ?? ''
  console.log('week note:', note.replace(/\s+/g, ' ').slice(0, 120))
  const rows = await page.$$eval('.week-table__row', (els) => els.length)
  console.log('week rows:', rows)
  await page.evaluate(() => {
    const el = document.querySelector('.week-chart')
    if (el) el.scrollIntoView({ block: 'center' })
  })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui11-report-weeks.png') })

  console.log('OK: 第 11 阶段截图已生成')
} finally {
  await app.close()
}
