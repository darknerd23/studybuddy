/**
 * 003：阶段 3 周期复习与报告相关索引。
 * fsrs_card 增加完整调度状态 JSON（保留学习步骤等 ts-fsrs 内部状态）。
 */
export const migration003 = {
  version: 3,
  name: '003_review',
  sql: `
ALTER TABLE fsrs_card ADD COLUMN memory_state_json TEXT;

CREATE INDEX IF NOT EXISTS idx_fsrs_due ON fsrs_card(due_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_review_task_slot ON review_task(plan_id, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_review_task_status ON review_task(status, created_at);
CREATE INDEX IF NOT EXISTS idx_answer_created ON student_answer(created_at);
CREATE INDEX IF NOT EXISTS idx_session_started ON practice_session(started_at);
CREATE INDEX IF NOT EXISTS idx_mistake_first_seen ON mistake(first_seen_at);
`
}