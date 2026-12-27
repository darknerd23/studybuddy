import type { Migration } from './types'

/**
 * 追问记录：把答题页「问教练」的每次问答留在本地，
 * 用于管理员/自学者复盘“到底卡在哪一步”，也是后续自适应出题的训练信号。
 * 只存题目 id / 知识点 id / 文本，不含图片和姓名，随学习者数据库一起隔离。
 */
export const migration006: Migration = {
  version: 6,
  name: '006_coach_log',
  sql: `
CREATE TABLE IF NOT EXISTS coach_log (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  question_id TEXT,
  kp_id TEXT,
  message TEXT NOT NULL,
  reply TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  blocked INTEGER NOT NULL DEFAULT 0,
  demand_answer INTEGER NOT NULL DEFAULT 0,
  offline INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coach_log_created ON coach_log(created_at);
CREATE INDEX IF NOT EXISTS idx_coach_log_kp ON coach_log(kp_id, created_at);
CREATE INDEX IF NOT EXISTS idx_coach_log_question ON coach_log(question_id);
`
}
