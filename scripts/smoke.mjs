// 启动冒烟测试（阶段 2）：启动构建产物，走一遍
// 儿童首页 → 家长门设置密码 → 导入教材并等待解析 → 知识图谱 → 题目生成/审核 → 返回儿童端 → 完成一组练习 → 错题本
// 用法：node scripts/smoke.mjs
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDocx = join(root, 'tests', 'fixtures', 'sample.docx')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-smoke-'))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const env = { ...process.env, STUDYBUDDY_DATA_DIR: dataDir }
delete env.ELECTRON_RUN_AS_NODE

// SMOKE_EXE 可指定已打包的可执行文件（如 release/win-unpacked/小学学习助手.exe），用于验证安装包构建产物
const smokeExe = process.env.SMOKE_EXE
const app = smokeExe
  ? await electron.launch({ executablePath: smokeExe, args: [], env, timeout: 60000 })
  : await electron.launch({ args: [root], env, timeout: 60000 })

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
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[renderer error]', msg.text())
  })

  // 1) 儿童首页
  await page.waitForSelector('.child-title', { timeout: 30000 })
  console.log('child title:', await page.textContent('.child-title'))
  await page.screenshot({ path: join(artifacts, 'smoke-child-home.png') })

  // 2) 家长门：首次设置密码
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.modal .modal-title', { timeout: 8000 })
  console.log('gate title:', await page.textContent('.modal .modal-title'))
  const inputs = await page.$$('.modal .pin-input')
  if (inputs.length !== 2) throw new Error('首次进入应出现设置密码与确认密码两个输入框，实际：' + inputs.length)
  await inputs[0].fill('1234')
  await inputs[1].fill('1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })
  await page.waitForSelector('.page-title', { timeout: 8000 })
  console.log('parent heading:', await page.textContent('.page-title'))

  // 3) 教材导入（通过应用自身 IPC 传入本地 fixture，模拟家长选择文件），等待后台解析完成
  const imported = await invoke(page, 'textbook:importPaths', { paths: [fixtureDocx] })
  if (!imported.imported || imported.imported.length !== 1) throw new Error('教材导入失败：' + JSON.stringify(imported))
  const textbookId = imported.imported[0].id
  let detail = null
  for (let i = 0; i < 60; i++) {
    detail = await invoke(page, 'textbook:get', { id: textbookId })
    if (detail.textbook.parseStatus === 'done') break
    if (detail.textbook.parseStatus === 'failed') throw new Error('教材解析失败：' + detail.textbook.parseError)
    await page.waitForTimeout(250)
  }
  if (!detail || detail.textbook.parseStatus !== 'done') throw new Error('等待教材解析超时')
  console.log('parsed textbook:', detail.textbook.title, 'kps:', detail.kps.length)

  // 4) 家长端各页面
  await page.click('.parent-nav a[href="#/parent/textbooks"]')
  await page.waitForSelector('.tb-card', { timeout: 10000 })
  await page.screenshot({ path: join(artifacts, 'smoke-textbooks.png') })

  await page.click('.parent-nav a[href="#/parent/knowledge"]')
  await page.waitForSelector('.kg-node', { timeout: 10000 })
  console.log('knowledge nodes:', (await page.$$('.kg-node')).length)
  await page.screenshot({ path: join(artifacts, 'smoke-knowledge.png') })

  await page.click('.parent-nav a[href="#/parent/questions"]')
  await page.waitForSelector('.page-title', { timeout: 8000 })
  await page.click('button:has-text("生成练习题")')
  await page.waitForSelector('.modal .modal-title', { timeout: 5000 })
  await page.click('.modal button:has-text("开始生成")')
  await page.waitForSelector('.qreview-card', { timeout: 20000 })
  await page.waitForTimeout(400)
  const qCount = (await page.$$('.qreview-card')).length
  console.log('generated questions shown:', qCount)
  if (qCount < 1) throw new Error('生成题目后列表为空')
  await page.screenshot({ path: join(artifacts, 'smoke-questions.png') })

  await page.click('.parent-nav a[href="#/parent/models"]')
  await page.waitForSelector('.page-title', { timeout: 8000 })
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(artifacts, 'smoke-models.png') })

  await page.click('.parent-nav a[href="#/parent/data"]')
  await page.waitForSelector('.page-title', { timeout: 8000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'smoke-data.png') })

  // 5) 返回儿童端并开始练习
  await page.click('.parent-side__foot button:has-text("返回学习端")')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForTimeout(300)
  await page.click('.child-actions .qbtn:has-text("开始")')
  await page.waitForSelector('.practice-start', { timeout: 10000 })
  await page.screenshot({ path: join(artifacts, 'smoke-practice-start.png') })
  await page.click('.practice-start .qbtn:has-text("开始练习")')
  await page.waitForSelector('.practice-qcard', { timeout: 20000 })
  console.log(
    'voice controls:',
    (await page.$('.q-speak')) ? '读题按钮' : '无',
    (await page.$('.q-mic')) ? '+ 按住说按钮' : ''
  )
  await page.screenshot({ path: join(artifacts, 'smoke-practice-question.png') })

  let feedbackShotDone = false
  for (let step = 0; step < 10; step++) {
    await page.waitForSelector('.practice-qcard', { timeout: 20000 })
    const hasFeedback = await page.$('.feedback')
    if (!hasFeedback) {
      const opts = await page.$$('.opt-btn')
      if (opts.length > 0) {
        // 第一题故意选最后一项，用于验证错题收录与错因选择流程
        await (step === 0 ? opts[opts.length - 1] : opts[0]).click()
      } else {
        const input = await page.$('.answer-input')
        if (!input) throw new Error('既没有选项也没有输入框')
        await input.fill(step === 0 ? '还没想好呢' : '长方形')
      }
      await page.click('.practice-qcard > .q-actions .qbtn')
      await page.waitForSelector('.feedback', { timeout: 10000 })
      if (!feedbackShotDone) {
        const chips = await page.$$('.cause-chip')
        if (chips.length > 0) {
          // 体验错因自选：点选一个错因，等待保存完成
          await chips[0].click()
          await page.waitForTimeout(400)
        }
        await page.screenshot({ path: join(artifacts, 'smoke-practice-feedback.png') })
        feedbackShotDone = true
      }
    }
    const nextBtn = await page.$(
      '.feedback .q-actions .qbtn:has-text("下一题"), .feedback .q-actions .qbtn:has-text("完成练习")'
    )
    if (!nextBtn) throw new Error('未找到下一题/完成按钮')
    const label = (await nextBtn.textContent()) ?? ''
    await nextBtn.click()
    if (label.includes('完成练习')) break
    await page.waitForTimeout(350)
  }

  await page.waitForSelector('.practice-summary', { timeout: 20000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'smoke-practice-summary.png') })
  console.log('practice summary:', (await page.textContent('.practice-summary .child-title'))?.trim())

  // 6) 错题本
  await page.click('.practice-summary .qbtn:has-text("看看错题")')
  await page.waitForSelector('.mistakes-screen', { timeout: 10000 })
  await page.waitForTimeout(400)
  const mistakeCards = await page.$$('.mistake-card')
  console.log('mistake cards:', mistakeCards.length)
  await page.screenshot({ path: join(artifacts, 'smoke-mistakes.png') })

  // 7) 首页出现“今日复习”（FSRS 到期任务），进入变式复习并完成
  await page.click('.practice-back')
  await page.waitForSelector('.child-title', { timeout: 10000 })
  await page.waitForSelector('.child-actions .qbtn:has-text("今日复习")', { timeout: 10000 })
  await page.screenshot({ path: join(artifacts, 'smoke-child-home-review.png') })
  await page.click('.child-actions .qbtn:has-text("今日复习")')
  await page.waitForSelector('.practice-qcard', { timeout: 20000 })
  await page.waitForTimeout(650)
  await page.screenshot({ path: join(artifacts, 'smoke-review-question.png') })
  for (let step = 0; step < 8; step++) {
    await page.waitForSelector('.practice-qcard', { timeout: 15000 })
    const hasFeedback = await page.$('.feedback')
    if (!hasFeedback) {
      const opts = await page.$$('.opt-btn')
      if (opts.length > 0) {
        await opts[0].click()
      } else {
        const input = await page.$('.answer-input')
        if (!input) throw new Error('复习题既没有选项也没有输入框')
        await input.fill('长方形')
      }
      await page.click('.practice-qcard > .q-actions .qbtn')
      await page.waitForSelector('.feedback', { timeout: 10000 })
    }
    const nextBtn = await page.$(
      '.feedback .q-actions .qbtn:has-text("下一题"), .feedback .q-actions .qbtn:has-text("完成练习")'
    )
    if (!nextBtn) throw new Error('复习题未找到下一题/完成按钮')
    const label = (await nextBtn.textContent()) ?? ''
    await nextBtn.click()
    if (label.includes('完成练习')) break
    await page.waitForTimeout(320)
  }
  await page.waitForSelector('.practice-summary', { timeout: 20000 })
  console.log('review summary:', (await page.textContent('.practice-summary .child-title'))?.trim())

  // 8) 家长门验证（已有密码）→ 学习报告页
  await page.click('.practice-summary .qbtn:has-text("回首页")')
  await page.waitForSelector('.child-actions', { timeout: 10000 })
  await page.waitForTimeout(400)
  try {
    await page.keyboard.press('Control+Shift+P')
    await page.waitForSelector('.modal .pin-input', { timeout: 4000 })
  } catch {
    // 页面切换动画期间快捷键可能未生效，重试一次
    await page.waitForTimeout(400)
    await page.keyboard.press('Control+Shift+P')
    await page.waitForSelector('.modal .pin-input', { timeout: 8000 })
  }
  const pinInputs = await page.$$('.modal .pin-input')
  await pinInputs[0].fill('1234')
  await page.click('.modal button[type=submit]')
  await page.waitForSelector('.parent-shell', { timeout: 15000 })
  await page.click('.parent-nav a[href="#/parent/report"]')
  await page.waitForSelector('.report-page .stat-row', { timeout: 15000 })
  await page.waitForTimeout(600)
  console.log('report stat cards:', (await page.$$('.report-page .stat-card')).length)
  await page.screenshot({ path: join(artifacts, 'smoke-report.png') })

  // 9) 作业照片：导入一张作业照片（真实质量检测 + Tesseract OCR + 本地规则拆分）→ 家长审核收录错题
  const hwPhoto = join(root, 'tests', 'fixtures', 'smoke-homework.png')
  const importRes = await page.evaluate(
    ([ch, data]) => window.study.invoke(ch, data),
    ['homework:importPaths', { paths: [hwPhoto], title: '冒烟作业', subject: 'math', grade: 2 }]
  )
  if (!importRes?.ok) throw new Error('导入作业照片失败：' + JSON.stringify(importRes))
  await page.click('.parent-nav a[href="#/parent/report"]')
  await page.waitForSelector('.report-page .stat-row', { timeout: 10000 })
  await page.click('.parent-nav a[href="#/parent/homework"]')
  await page.waitForSelector('.hw-batch', { timeout: 10000 })
  await page.click('.hw-batch')
  await page.waitForSelector('.hw-q--pending', { timeout: 60000 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(artifacts, 'smoke-homework-pending.png') })
  const pendingBefore = await page.$$eval('.hw-q--pending', (els) => els.length)
  console.log('homework pending questions:', pendingBefore)
  await page.click('.hw-q--pending .hw-choice')
  await page.waitForSelector('.hw-q--pending .hw-select', { timeout: 5000 })
  const kpOptions = await page.$$eval('.hw-q--pending .hw-select option', (els) =>
    els.map((e) => e.value).filter(Boolean)
  )
  if (kpOptions.length === 0) throw new Error('知识点下拉为空')
  await page.selectOption('.hw-q--pending .hw-select', kpOptions[0])
  await page.click('.hw-q--pending .btn--primary')
  await page.waitForFunction((n) => document.querySelectorAll('.hw-q--pending').length < n, pendingBefore, {
    timeout: 15000
  })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(artifacts, 'smoke-homework.png') })

  // 10) 薄弱点看板（7/30/90 天）→ 一键准备专项练习
  await page.click('.parent-nav a[href="#/parent/weakness"]')
  await page.waitForSelector('.weak-page .weak-card', { timeout: 15000 })
  await page.waitForTimeout(500)
  console.log(
    'weakness cards:',
    await page.$$eval('.weak-page .weak-card', (els) => els.length),
    'first:',
    (await page.textContent('.weak-page .weak-name'))?.trim()
  )
  await page.screenshot({ path: join(artifacts, 'smoke-weakness.png') })
  await page.click('.weak-plan .btn--primary')
  await page.waitForTimeout(1200)
  const activeAfterWeak = await page.evaluate(
    ([ch]) => window.study.invoke(ch, undefined),
    ['practice:active']
  )
  console.log(
    'weakness review session:',
    activeAfterWeak?.ok && activeAfterWeak.data?.session?.id ? 'ready' : 'none'
  )

  // 11) 数据与备份：恢复按钮、语音设置开关；语音识别不可用时优雅返回错误而非崩溃
  await page.click('.parent-nav a[href="#/parent/data"]')
  await page.waitForSelector('.parent-content .card', { timeout: 10000 })
  await page.waitForTimeout(600)
  console.log(
    'backup restore buttons:',
    await page.$$eval('button', (els) => els.filter((b) => (b.textContent ?? '').includes('恢复到此备份')).length),
    'voice switches:',
    await page.$$eval('.hw-switch', (els) => els.length)
  )
  await page.screenshot({ path: join(artifacts, 'smoke-data.png') })
  const asrStart = await page.evaluate(([ch]) => window.study.invoke(ch), ['voice:listen-start'])
  const asrStop = await page.evaluate(([ch]) => window.study.invoke(ch), ['voice:listen-stop'])
  console.log(
    'voice hold-to-talk fallback:',
    asrStart?.ok && asrStart.data?.started
      ? asrStop?.data?.text
        ? `recognized:${asrStop.data.text}`
        : `graceful:${asrStop?.data?.error ?? 'no-result'}`
      : `graceful:${asrStart?.data?.error ?? 'unavailable'}`
  )

  console.log('SMOKE PASS')
} catch (err) {
  console.error('SMOKE FAIL:', err)
  try {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(artifacts, 'smoke-failure.png') })
    console.error('page text:', (await page.evaluate(() => document.body.innerText)).slice(0, 600))
  } catch {
    // 忽略失败时的截图异常
  }
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
