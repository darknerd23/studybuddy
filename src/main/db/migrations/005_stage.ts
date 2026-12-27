import type { Migration } from './types'

/** 学段扩展：教材与知识点加 stage（primary/junior/senior/college/graduate），老数据一律视为小学 */
export const migration005: Migration = {
  version: 5,
  name: '005_stage',
  sql: `
ALTER TABLE textbook ADD COLUMN stage TEXT NOT NULL DEFAULT 'primary';
ALTER TABLE knowledge_point ADD COLUMN stage TEXT;
UPDATE knowledge_point
   SET stage = COALESCE(
     (SELECT t.stage FROM textbook t WHERE t.id = knowledge_point.textbook_id),
     'primary'
   )
 WHERE stage IS NULL;
CREATE INDEX IF NOT EXISTS idx_textbook_stage ON textbook(stage, subject, grade);
CREATE INDEX IF NOT EXISTS idx_kp_stage ON knowledge_point(stage);
`
}
