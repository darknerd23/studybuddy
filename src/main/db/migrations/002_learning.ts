import type { Migration } from './types'

/**
 * 002：学习闭环相关表（知识状态、题目、练习、作答、错题、复习、作业照片、薄弱点快照）。
 * 阶段 1 先建表并写入内置错因标签，阶段 2~4 直接启用，避免后续频繁改表。
 */
export const migration002: Migration = {
  version: 2,
  name: '002_learning',
  sql: `
CREATE TABLE cause_tag (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  is_builtin INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
INSERT INTO cause_tag (code, name, description, is_builtin, sort_order) VALUES
  ('concept_unclear', '概念不清', '对知识点的定义或含义理解不到位', 1, 1),
  ('misread', '审题错误', '没有看清题目要求或漏看关键条件', 1, 2),
  ('calculation', '计算错误', '思路正确但计算过程出错', 1, 3),
  ('method_missing', '方法不会', '不知道用哪种方法或步骤来解', 1, 4),
  ('careless', '粗心', '会做但书写、抄写、符号等疏忽', 1, 5),
  ('transfer_fail', '迁移失败', '原题会做，换个情境或问法就不会', 1, 6);

CREATE TABLE knowledge_state (
  kp_id TEXT PRIMARY KEY,
  mastery REAL NOT NULL DEFAULT 0.3,
  accuracy REAL NOT NULL DEFAULT 0,
  practice_count INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  hint_count INTEGER NOT NULL DEFAULT 0,
  avg_time_sec REAL NOT NULL DEFAULT 0,
  last_practiced_at TEXT,
  error_distribution_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE mastery_history (
  id TEXT PRIMARY KEY,
  kp_id TEXT NOT NULL,
  mastery REAL NOT NULL,
  trigger TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX idx_mastery_history_kp ON mastery_history(kp_id, recorded_at);

CREATE TABLE question (
  id TEXT PRIMARY KEY,
  textbook_id TEXT,
  chapter_id TEXT,
  kp_id TEXT,
  batch_id TEXT,
  source TEXT NOT NULL DEFAULT 'template',
  type TEXT NOT NULL,
  stem TEXT NOT NULL,
  options_json TEXT,
  answer TEXT NOT NULL,
  explanation TEXT,
  steps_json TEXT,
  difficulty TEXT NOT NULL DEFAULT 'normal',
  est_seconds INTEGER NOT NULL DEFAULT 60,
  textbook_ref_json TEXT,
  stage TEXT NOT NULL DEFAULT 'basic',
  order_index INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  variant_of_question_id TEXT,
  variant_group_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  audit_status TEXT NOT NULL DEFAULT 'pending',
  model_used TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_question_kp ON question(kp_id);
CREATE INDEX idx_question_batch ON question(batch_id, order_index);
CREATE INDEX idx_question_hash ON question(content_hash);

CREATE TABLE question_batch (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'practice',
  params_json TEXT NOT NULL,
  kp_ids_json TEXT,
  ordered_ids_json TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  fallback_used INTEGER NOT NULL DEFAULT 0,
  model_used TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE practice_session (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'daily',
  batch_id TEXT,
  grade INTEGER,
  subject TEXT,
  chapter_id TEXT,
  kp_ids_json TEXT,
  status TEXT NOT NULL DEFAULT 'in_progress',
  current_index INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  hint_total INTEGER NOT NULL DEFAULT 0,
  elapsed_sec INTEGER NOT NULL DEFAULT 0,
  resume_state_json TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE student_answer (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  kp_id TEXT,
  answer_text TEXT,
  is_correct INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  time_spent_sec INTEGER NOT NULL DEFAULT 0,
  hint_count INTEGER NOT NULL DEFAULT 0,
  hints_viewed_json TEXT,
  cause_code TEXT,
  self_reflection TEXT,
  ai_feedback TEXT,
  graded_by TEXT NOT NULL DEFAULT 'rule',
  grading_confidence REAL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_answer_session ON student_answer(session_id);
CREATE INDEX idx_answer_kp ON student_answer(kp_id, created_at);

CREATE TABLE mistake (
  id TEXT PRIMARY KEY,
  question_id TEXT,
  kp_id TEXT NOT NULL,
  chapter_id TEXT,
  textbook_id TEXT,
  source TEXT NOT NULL,
  stem TEXT NOT NULL,
  options_json TEXT,
  correct_answer TEXT,
  student_answer TEXT,
  analysis TEXT,
  cause_code TEXT,
  cause_codes_json TEXT,
  difficulty TEXT,
  confidence REAL,
  review_status TEXT NOT NULL DEFAULT 'auto_approved',
  mastery_status TEXT NOT NULL DEFAULT 'unmastered',
  dedupe_key TEXT NOT NULL UNIQUE,
  stem_hash TEXT NOT NULL,
  similarity_cluster_id TEXT,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_mistake_kp ON mistake(kp_id);
CREATE INDEX idx_mistake_source ON mistake(source, review_status);
CREATE INDEX idx_mistake_chapter ON mistake(chapter_id);

CREATE TABLE mistake_evidence (
  id TEXT PRIMARY KEY,
  mistake_id TEXT NOT NULL,
  source TEXT NOT NULL,
  student_answer_id TEXT,
  extracted_question_id TEXT,
  page_ref TEXT,
  student_answer TEXT,
  is_correct INTEGER NOT NULL DEFAULT 0,
  confidence REAL,
  observed_at TEXT NOT NULL
);
CREATE INDEX idx_evidence_mistake ON mistake_evidence(mistake_id, observed_at);

CREATE TABLE review_plan (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cycle TEXT NOT NULL,
  cycle_days INTEGER,
  count INTEGER NOT NULL DEFAULT 5,
  difficulty TEXT NOT NULL DEFAULT 'auto',
  grade INTEGER,
  subject TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE review_task (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  batch_id TEXT,
  kp_ids_json TEXT,
  source_mistake_ids_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  completed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE fsrs_card (
  id TEXT PRIMARY KEY,
  mistake_id TEXT NOT NULL UNIQUE,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  elapsed_days REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  state INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_review_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE homework_batch (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  grade INTEGER,
  subject TEXT,
  homework_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE homework_photo (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  thumb_path TEXT,
  file_hash TEXT NOT NULL UNIQUE,
  dhash TEXT,
  width INTEGER,
  height INTEGER,
  mime TEXT,
  file_size INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE homework_page (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  photo_id TEXT NOT NULL,
  page_order INTEGER NOT NULL DEFAULT 0,
  rotation INTEGER NOT NULL DEFAULT 0,
  crop_json TEXT,
  quality_json TEXT,
  passed INTEGER NOT NULL DEFAULT 0,
  ocr_text TEXT,
  ocr_confidence REAL,
  recognition_status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_hw_page_batch ON homework_page(batch_id, page_order);

CREATE TABLE extracted_homework_question (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0,
  question_text TEXT NOT NULL,
  stem_hash TEXT NOT NULL,
  student_answer TEXT,
  correct_answer TEXT,
  is_correct INTEGER,
  kp_id TEXT,
  chapter_id TEXT,
  textbook_id TEXT,
  cause_code TEXT,
  difficulty TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  textbook_ref_json TEXT,
  suggestion TEXT,
  grading_basis TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending_parent',
  mistake_id TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_hw_q_batch ON extracted_homework_question(batch_id, review_status);

CREATE TABLE homework_grading_result (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  page_id TEXT,
  extracted_question_id TEXT,
  schema_version TEXT NOT NULL DEFAULT 'hw-v1',
  model_used TEXT,
  engine TEXT NOT NULL DEFAULT 'ocr-rule',
  confidence REAL,
  summary_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE weakness_analysis_snapshot (
  id TEXT PRIMARY KEY,
  window_days INTEGER NOT NULL,
  grade INTEGER,
  subject TEXT,
  generated_at TEXT NOT NULL,
  data_cutoff_at TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  ranking_json TEXT NOT NULL,
  plan_json TEXT NOT NULL
);
`
}