// 界面自检：截图验证本轮三项新功能的界面（AI 生成教材弹窗 / 学习者管理 / 儿童端简化选范围）
// 用法：node scripts/ui-check-new.mjs 【需先 npm run build】
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-ui-'))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: [root], env, timeout: 60000 })

async function invoke(page, channel, payload) {
  const res = await page.evaluate(
    ([ch, data]) => window.study.invoke(ch, data),
    [channel, payload]
  )
  if (!res || !res.ok) throw new Error(`IPC ${channel} 失败：` + JSON.stringify(res && res.error))
  return res.data
}

try {
  const page = await app.firstWindow({ timeout: 30000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForSelector('.child-title', { timeout: 30000 })

  // 家长门首次设置密码
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  const pins = await page.$$('.modal .pin-input')
  await pins[0].fill('1234')
  await pins[1].fill('1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })

  // 导入一本教材并等解析完成，让儿童端有可练的知识点
  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx] })
  const textbookId = imported.imported[0].id
  for (let i = 0; i < 80; i++) {
    const detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    await page.waitForTimeout(250)
  }

  // 1) 教材库：智能生成教材入口 + 弹窗（按教材版本 / 按我的需求）
  await page.click('.parent-nav a[href="#/parent/textbooks"]')
  await page.waitForSelector('.tb-card', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui-textbooks-ai-entry.png') })
  await page.click('button:has-text("智能生成教材")')
  await page.waitForSelector('.modal .modal-title', { timeout: 5000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui-textbooks-ai-modal.png') })
  // 切到「按我的需求」：学段可选到研究生、科目可自输、需求文本框、参照结构
  await page.click('.modal button:has-text("按我的需求")')
  await page.waitForTimeout(300)
  await page.selectOption('.modal select >> nth=0', 'graduate')
  await page.waitForTimeout(200)
  await page.selectOption('.modal select >> nth=2', '__custom__')
  await page.waitForTimeout(200)
  await page.fill('.modal input[placeholder*="操作系统"]', '机器学习')
  await page.fill('.modal textarea', '我是研一学生，想做课题，需要吃透模型评估与过拟合的诊断方法。')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'ui-textbooks-ai-modal-custom.png') })
  await page.click('.modal button:has-text("关闭")')

  // 2) 学习者管理：新增一个学习者
  await page.click('.parent-nav a[href="#/parent/learners"]')
  await page.waitForSelector('.learner-row', { timeout: 10000 })
  await page.fill('input[placeholder*="新学习者的名字"]', '朵朵')
  await page.click('button:has-text("添加学习者")')
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(artifacts, 'ui-learners.png') })

  // 3) 儿童端：简化后的准备页
  await page.click('.parent-side__foot button:has-text("返回学习端")')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui-child-home-learners.png') })
  const focusCard = await page.$('.focus-card')
  console.log('focus card:', focusCard ? 'shown' : 'hidden')

  // 准备页（无进行中的练习时才会出现）：一键态 + 展开态的学段/年级/科目/单元
  await page.click('.child-actions .qbtn:has-text("开始")')
  await page.waitForSelector('.practice-start', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'ui-child-practice-simple.png') })
  await page.click('.scope-toggle')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'ui-child-practice-expanded.png') })

  // 今日「只练还不熟」一键开练：点一下直接进入答题，不再停在准备页
  await page.click('.practice-start .qbtn:has-text("返回首页")')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(500)
  if (focusCard) {
    await page.click('.focus-card .qbtn')
    await page.waitForSelector('.practice-qcard', { timeout: 15000 })
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(artifacts, 'ui-child-focus-autostart.png') })
    const qText = (await page.textContent('.practice-count').catch(() => '')) ?? ''
    console.log('focus autostart: ok', qText.trim())
    await page.click('.practice-back')
    await page.waitForSelector('.child-title', { timeout: 10000 })
    await page.waitForTimeout(300)
  }

  // 4) 儿童端学习者切换弹窗（需要 2 个学习者才会显示入口）
  await page.waitForTimeout(800)
  const picker = await page.$('.pill--learner')
  console.log('learner pill:', picker ? 'shown' : 'hidden')
  if (picker) {
    await picker.click()
    await page.waitForSelector('.learner-pick', { timeout: 5000 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(artifacts, 'ui-child-learner-picker.png') })
  }

  console.log('UI CHECK PASS')
} catch (err) {
  console.error('UI CHECK FAIL:', err)
  try {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(artifacts, 'ui-check-failure.png') })
    console.error('page text:', (await page.evaluate(() => document.body.innerText)).slice(0, 800))
  } catch {
    // 忽略
  }
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}

