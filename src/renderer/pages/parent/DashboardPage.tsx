import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { BackupDTO, ModelConfigDTO, TextbookSummary } from '@shared/types'
import { PARSE_STATUS_LABEL, gradeLabelOf, subjectLabel } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'
import { formatBytes, formatDateTime } from '../../utils/format'

export function DashboardPage(): React.ReactElement {
  const navigate = useNavigate()
  const info = useAppStore((s) => s.info)
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([])
  const [models, setModels] = useState<ModelConfigDTO[]>([])
  const [backups, setBackups] = useState<BackupDTO[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    Promise.all([api.textbookList(), api.modelList(), api.backupList(5)])
      .then(([t, m, b]) => {
        if (!alive) return
        setTextbooks(t)
        setModels(m)
        setBackups(b)
      })
      .catch((err) => useAppStore.getState().showToast(errorMessage(err, '加载总览失败'), 'error'))
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const active = textbooks.filter((t) => !t.deletedAt)
  const deletedCount = textbooks.length - active.length
  const chapterCount = active.reduce((sum, t) => sum + t.chapterCount, 0)
  const kpCount = active.reduce((sum, t) => sum + t.kpCount, 0)
  const enabledModels = models.filter((m) => m.enabled).length
  const pendingCount = active.filter((t) => t.parseStatus === 'pending' || t.parseStatus === 'parsing').length

  return (
    <div>
      <h1 className="page-title">总览</h1>
      <p className="page-desc">本地学习数据一目了然。数据默认全部保存在本机，作业照片不会上传云端。</p>

      <div className="stat-row" style={{ marginTop: 22 }}>
        <div className="stat-card">
          <span className="stat-card__value">{active.length}</span>
          <span className="stat-card__label">教材（本）{deletedCount > 0 ? ` · 回收站 ${deletedCount}` : ''}</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">{chapterCount}</span>
          <span className="stat-card__label">章节（个）</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">{kpCount}</span>
          <span className="stat-card__label">知识点（个）</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">
            {enabledModels}
            <span style={{ fontSize: 16, color: 'var(--c-ink-faint)', fontWeight: 700 }}> / {models.length}</span>
          </span>
          <span className="stat-card__label">已启用模型 / 全部配置</span>
        </div>
      </div>

      <div className="detail-grid" style={{ marginTop: 22 }}>
        <div className="col" style={{ gap: 20 }}>
          <div className="card">
            <div className="section-head">
              <h2 className="section-title">快速开始</h2>
            </div>
            <div className="col" style={{ gap: 10 }}>
              <button type="button" className="btn btn--primary" onClick={() => navigate('/parent/textbooks')}>
                上传并解析教材
              </button>
              <button type="button" className="btn" onClick={() => navigate('/parent/knowledge')}>
                查看知识图谱与掌握度
              </button>
              <button type="button" className="btn" onClick={() => navigate('/parent/questions')}>
                审核 AI 题目 / 生成练习题
              </button>
              <button type="button" className="btn" onClick={() => navigate('/parent/report')}>
                查看学习报告（近 7 / 30 天）
              </button>
              <button type="button" className="btn" onClick={() => navigate('/parent/models')}>
                配置模型（可选，不配置也能用本地规则）
              </button>
              <button type="button" className="btn" onClick={() => navigate('/parent/data')}>
                查看备份与数据位置
              </button>
            </div>
          </div>

          <div className="card">
            <div className="section-head">
              <h2 className="section-title">本机状态</h2>
            </div>
            <div className="col" style={{ gap: 8 }}>
              <div className="kv">
                <span>版本</span>
                <b>
                  v{info?.version ?? '0.5.0'} · {info?.stage ?? '阶段 5'}
                </b>
              </div>
              <div className="kv">
                <span>模型服务</span>
                <b>{info?.aiAvailable ? '已就绪（可选启用）' : '未配置（使用本地规则）'}</b>
              </div>
              <div className="kv">
                <span>密钥加密</span>
                <b>{info?.encryptionAvailable ? 'Windows DPAPI 可用' : '系统加密不可用'}</b>
              </div>
              <div className="kv">
                <span>最近备份</span>
                <b>{backups[0] ? `${formatDateTime(backups[0].createdAt)}（${formatBytes(backups[0].size)}）` : '暂无'}</b>
              </div>
              {pendingCount > 0 ? (
                <div className="alert alert--warn" style={{ marginTop: 6 }}>
                  有 {pendingCount} 本教材正在解析，完成后会自动刷新。
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="card">
          <div className="section-head">
            <h2 className="section-title">最近的教材</h2>
            {active.length > 0 ? (
              <button type="button" className="btn btn--sm" onClick={() => navigate('/parent/textbooks')}>
                查看全部
              </button>
            ) : null}
          </div>
          {loading ? (
            <div className="empty">
              <span className="spinner" /> 正在加载…
            </div>
          ) : active.length === 0 ? (
            <div className="empty">
              还没有教材。点击左侧「上传并解析教材」，支持 PDF、Word(.docx)、PPT(.pptx)、EPUB、图片（PNG/JPG）。
            </div>
          ) : (
            <div className="col" style={{ gap: 10 }}>
              {active.slice(0, 6).map((tb) => (
                <div
                  key={tb.id}
                  className="row row--between"
                  style={{
                    padding: '12px 14px',
                    borderRadius: 14,
                    border: '1px solid var(--c-line)',
                    cursor: 'pointer'
                  }}
                  onClick={() => navigate(`/parent/textbooks/${tb.id}`)}
                >
                  <div className="grow">
                    <div style={{ fontWeight: 800 }}>{tb.title}</div>
                    <div className="faint small">
                      {subjectLabel(tb.subject)} · {gradeLabelOf(tb.stage, tb.grade)} · {tb.chapterCount} 章 · {tb.kpCount} 个知识点
                    </div>
                  </div>
                  <span
                    className={`badge ${
                      tb.parseStatus === 'done'
                        ? 'badge--mint'
                        : tb.parseStatus === 'failed'
                          ? 'badge--coral'
                          : 'badge--sun'
                    }`}
                  >
                    {PARSE_STATUS_LABEL[tb.parseStatus]}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <div className="section-head">
          <h2 className="section-title">阶段路线</h2>
          <span className="chip">当前：阶段 5</span>
        </div>
        <div className="col" style={{ gap: 8 }}>
          <div className="row row--top">
            <span className="badge badge--mint">已完成 · 阶段 1</span>
            <span className="muted small">
              Electron 壳、SQLite（WAL/事务/迁移/备份/异常恢复）、任务队列、教材上传解析（章节与知识点带出处）、版本历史与恢复、学习端基础界面、管理员门、模型配置（DPAPI 加密）
            </span>
          </div>
          <div className="row row--top">
            <span className="badge badge--mint">已完成 · 阶段 2</span>
            <span className="muted small">
              知识图谱与掌握度、RAG 出题（AI 优先 + 引用核对 + 模板降级）、分层练习、答题诊断与错因自选、错题自动入库去重合并、错题本与一键复习、题目审核与重新生成
            </span>
          </div>
          <div className="row row--top">
            <span className="badge badge--mint">已完成 · 阶段 3</span>
            <span className="muted small">
              周期复习（FSRS 调度 + 今日复习任务 + 变式题 + 迁移失败归因）、近 7/30 天学习报告（错因分布、薄弱知识点、进步榜、家庭建议）、可选 AI 阶段反馈
            </span>
          </div>
          <div className="row row--top">
            <span className="badge badge--mint">已完成 · 阶段 4</span>
            <span className="muted small">
              作业照片全流程（照片去重、模糊/过暗/反光/低分辨率检测与重拍建议、本地 OCR、置信度路由管理员审核、错题去重合并、云端分析需授权、导出与删除）、薄弱点 7/30/90 天看板与一键专项练习、隐私授权开关
            </span>
          </div>
          <div className="row row--top">
            <span className="badge badge--mint">已完成 · 阶段 5</span>
            <span className="muted small">
              语音交互（点击朗读题目/讲解的 Windows 本地 SAPI 语音、按住说话识别且失败回退键盘）、备份恢复（校验和与完整性校验、恢复前自动备份、旧版本备份自动迁移）、崩溃恢复提示、全流程 Playwright E2E 冒烟与 NSIS 安装包
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}