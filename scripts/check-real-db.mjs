// 检查真实数据目录里各学习者数据库的迁移版本与数据量（只读打开）
import { existsSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

// 新版本数据目录是 StudyBuddy；老版本（改名前的「小学学习助手」）仍兼容检查
const newRoot = join(process.env.APPDATA, 'StudyBuddy')
const legacyRoot = join(process.env.APPDATA, '小学学习助手')
const root = existsSync(join(newRoot, 'studybuddy.db')) ? newRoot : legacyRoot
const learnersDir = join(root, 'learners')
const learnerDbs = existsSync(learnersDir)
  ? readdirSync(learnersDir).map((id) => join(learnersDir, id, 'studybuddy.db')).filter((f) => existsSync(f))
  : []
const dbs = [join(root, 'studybuddy.db'), ...learnerDbs]

for (const file of dbs) {
  const db = new DatabaseSync(file, { readOnly: true })
  const version = db.prepare('PRAGMA user_version').get()
  const cols = db.prepare('PRAGMA table_info(textbook)').all().map((c) => c.name)
  const textbooks = db.prepare('SELECT COUNT(*) AS c FROM textbook WHERE deleted_at IS NULL').get()
  const kps = db.prepare('SELECT COUNT(*) AS c FROM knowledge_point').get()
  const stages = cols.includes('stage')
    ? db.prepare('SELECT stage, COUNT(*) AS c FROM textbook GROUP BY stage').all()
    : 'no stage column'
  console.log(file)
  console.log('  user_version:', version?.user_version, '| textbook.stage:', cols.includes('stage'))
  console.log('  textbooks:', textbooks?.c, '| kps:', kps?.c, '| stages:', JSON.stringify(stages))
  db.close()
}


