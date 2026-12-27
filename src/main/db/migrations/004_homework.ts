import type { Migration } from './types'

/** 阶段 4：作业照片分析补充字段与索引（OCR 错误提示、批次/页面查询索引） */
export const migration004: Migration = {
  version: 4,
  name: '004_homework',
  sql: `
ALTER TABLE homework_page ADD COLUMN ocr_error TEXT;
CREATE INDEX IF NOT EXISTS idx_hw_photo_batch ON homework_photo(batch_id);
CREATE INDEX IF NOT EXISTS idx_extracted_batch_status ON extracted_homework_question(batch_id, review_status);
CREATE INDEX IF NOT EXISTS idx_extracted_page ON extracted_homework_question(page_id, order_index);
CREATE INDEX IF NOT EXISTS idx_extracted_kp ON extracted_homework_question(kp_id);
`
}