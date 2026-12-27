import type { Migration } from './types'

/** 001：核心基础表（系统设置、模型配置、教材与知识内容、任务队列、备份、审计、AI 调用日志） */
export const migration001: Migration = {
  version: 1,
  name: '001_core',
  sql: `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE app_setting (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE model_config (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT,
  key_hint TEXT,
  text_model TEXT NOT NULL,
  vision_model TEXT,
  supports_vision INTEGER NOT NULL DEFAULT 0,
  supports_json_mode INTEGER NOT NULL DEFAULT 1,
  timeout_ms INTEGER NOT NULL DEFAULT 30000,
  max_retries INTEGER NOT NULL DEFAULT 2,
  temperature REAL NOT NULL DEFAULT 0.3,
  is_default INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE textbook (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT 'math',
  grade INTEGER NOT NULL DEFAULT 1,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_hash TEXT NOT NULL UNIQUE,
  file_type TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  parse_status TEXT NOT NULL DEFAULT 'pending',
  parse_error TEXT,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  analysis_json TEXT,
  current_version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE textbook_version (
  id TEXT PRIMARY KEY,
  textbook_id TEXT NOT NULL REFERENCES textbook(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  file_hash TEXT NOT NULL,
  change_summary TEXT,
  snapshot_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (textbook_id, version_no)
);

CREATE TABLE chapter (
  id TEXT PRIMARY KEY,
  textbook_id TEXT NOT NULL REFERENCES textbook(id) ON DELETE CASCADE,
  parent_id TEXT,
  level INTEGER NOT NULL DEFAULT 1,
  order_index INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  paragraph_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_chapter_textbook ON chapter(textbook_id, order_index);

CREATE TABLE knowledge_point (
  id TEXT PRIMARY KEY,
  textbook_id TEXT NOT NULL REFERENCES textbook(id) ON DELETE CASCADE,
  chapter_id TEXT,
  parent_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  grade INTEGER,
  subject TEXT,
  textbook_ref_json TEXT,
  origin TEXT NOT NULL DEFAULT 'textbook',
  review_status TEXT NOT NULL DEFAULT 'pending',
  order_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_kp_textbook ON knowledge_point(textbook_id, order_index);

CREATE TABLE textbook_chunk (
  id TEXT PRIMARY KEY,
  textbook_id TEXT NOT NULL REFERENCES textbook(id) ON DELETE CASCADE,
  chapter_id TEXT,
  page INTEGER,
  paragraph INTEGER,
  content TEXT NOT NULL,
  kp_ids_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_chunk_textbook ON textbook_chunk(textbook_id, page);

CREATE TABLE job (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  payload_json TEXT NOT NULL,
  checkpoint_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  progress REAL NOT NULL DEFAULT 0,
  progress_text TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_job_status ON job(status, priority, created_at);

CREATE TABLE backup_record (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  checksum TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE parent_audit_record (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_target ON parent_audit_record(target_type, target_id);

CREATE TABLE ai_call_log (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  request_hash TEXT,
  latency_ms INTEGER,
  status TEXT NOT NULL,
  error_code TEXT,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ai_log_created ON ai_call_log(created_at);
`
}