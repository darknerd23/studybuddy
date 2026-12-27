import type { Migration } from './types'

/**
 * 「读一读 · 记一记」：知识点讲解与闪卡。
 * lesson 按知识点缓存讲解（AI 或本地规则生成），cards_json 里存闪卡内容；
 * flashcard_review 单独记录每张卡的复习状态（盒子 / 到期时间），
 * 这样讲解换新版本也不会丢失复习进度。
 */
export const migration007: Migration = {
  version: 7,
  name: '007_lesson_flashcard',
  sql: `
CREATE TABLE IF NOT EXISTS lesson (
  kp_id TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  points_json TEXT NOT NULL,
  example TEXT,
  refs_json TEXT NOT NULL,
  cards_json TEXT NOT NULL,
  source TEXT NOT NULL,
  model_used TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lesson_updated ON lesson(updated_at);

CREATE TABLE IF NOT EXISTS flashcard_review (
  card_id TEXT PRIMARY KEY,
  kp_id TEXT NOT NULL,
  box INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_answer_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flashcard_due ON flashcard_review(due_at);
CREATE INDEX IF NOT EXISTS idx_flashcard_kp ON flashcard_review(kp_id);
`
}
