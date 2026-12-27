// 安装版验证：真实库副本上的「错题本按知识点聚类」+ 版本号
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'

const root = process.cwd()
const source = join(process.env.APPDATA, 'StudyBuddy')
const dataDir = mkdtempSync(join(tmpdir(), 'studybuddy-real-mistakes-'))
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

  const groups = await page.evaluate(async () => {
    const res = await window.study.invoke('mistake:groups', {})
    return res && res.ok ? res.data : res
  })
  console.log('groups:', Array.isArray(groups) ? groups.length : JSON.stringify(groups))
  if (Array.isArray(groups)) {
    console.log(
      'top group:',
      JSON.stringify({
        kp: groups[0]?.kpName,
        total: groups[0]?.total,
        unmastered: groups[0]?.unmastered,
        causes: groups[0]?.topCauses
      })
    )
  }

  await page.evaluate(() => {
    window.location.hash = '#/mistakes'
  })
  await page.waitForSelector('.mistake-group', { timeout: 20000 })
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(artifacts, 'installed-mistakes-grouped.png') })
  console.log('OK: 安装版错题聚类验证完成')
} finally {
  await app.close().catch(() => undefined)
}

// 无模型时不该有报错日志
const logFile = join(dataDir, 'logs', 'app.log')
if (existsSync(logFile)) {
  const errors = readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('"level":"error"'))
    .slice(-3)
  console.log('recent errors:', errors.length)
  if (errors.length) console.log(errors.join('\n'))
} else {
  console.log('logs dir:', existsSync(join(dataDir, 'logs')) ? readdirSync(join(dataDir, 'logs')).join(',') : 'none')
}
