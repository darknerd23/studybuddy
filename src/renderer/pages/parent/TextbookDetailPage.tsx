import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { JobDTO, TextbookDetail } from '@shared/types'
import { EDU_STAGE_LABEL, FILE_TYPE_LABEL, gradeLabelOf, normalizeStage, subjectLabel } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useAppStore } from '../../stores/useAppStore'
import { useTextbookStore } from '../../stores/useTextbookStore'
import { formatBytes, formatDateTime, pageRangeLabel } from '../../utils/format'

type ConfirmState =
  | { kind: 'reparse'; message: string }
  | { kind: 'delete'; message: string }
  | { kind: 'restoreVersion'; versionId: string; versionNo: number; message: string }
  | null

export function TextbookDetailPage(): React.ReactElement {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [detail, setDetail] = useState<TextbookDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState>(null)
  const [busy, setBusy] = useState(false)
  const jobs = useTextbookStore((s) => s.jobs)
  const reloadList = useTextbookStore((s) => s.load)
  const showToast = useAppStore((s) => s.showToast)

  const load = useCallback(async (): Promise<void> => {
    if (!id) return
    try {
      const data = await api.textbookGet(id)
      setDetail(data)
      setError(null)
    } catch (err) {
      setError(errorMessage(err, '读取教材详情失败'))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    setLoading(true)
    void load()
  }, [load])

  useEffect(() => {
    const off = api.onJobUpdate((job) => {
      if (job.textbookId === id && ['done', 'failed', 'canceled'].includes(job.status)) void load()
    })
    return off
  }, [id, load])

  const latestJob: JobDTO | undefined = useMemo(() => {
    if (!id) return undefined
    let latest: JobDTO | undefined
    for (const job of Object.values(jobs)) {
      if (job.textbookId !== id || (job.type !== 'parse_textbook' && job.type !== 'expand_textbook')) continue
      if (!latest || job.updatedAt > latest.updatedAt) latest = job
    }
    return latest
  }, [jobs, id])

  if (loading) {
    return (
      <div className="empty">
        <span className="spinner" /> 正在加载教材详情…
      </div>
    )
  }
  if (error || !detail) {
    return (
      <div>
        <div className="alert alert--error" style={{ marginBottom: 16 }}>
          {error ?? '教材不存在'}
        </div>
        <button type="button" className="btn" onClick={() => navigate('/parent/textbooks')}>
          ← 返回教材库
        </button>
      </div>
    )
  }

  const tb = detail.textbook
  const report = detail.report
  const parsing = tb.parseStatus === 'pending' || tb.parseStatus === 'parsing'

  const handleExport = async (): Promise<void> => {
    try {
      const res = await api.textbookExport(tb.id)
      if (res.canceled) return
      showToast(`报告已导出：${res.path ?? ''}`, 'success')
    } catch (err) {
      showToast(errorMessage(err, '导出失败'), 'error')
    }
  }

  const handleConfirm = async (): Promise<void> => {
    if (!confirm || busy) return
    setBusy(true)
    try {
      if (confirm.kind === 'reparse') {
        await api.textbookReparse(tb.id)
        showToast(tb.fileType === 'ai' ? '已开始重新生成讲解内容，请稍候' : '已开始重新解析，请稍候', 'info')
        await load()
      } else if (confirm.kind === 'delete') {
        await api.textbookDelete(tb.id)
        showToast('已移到回收站，可随时恢复', 'success')
        void reloadList()
        navigate('/parent/textbooks')
      } else {
        const updated = await api.textbookRestoreVersion(tb.id, confirm.versionId)
        setDetail(updated)
        showToast(`已恢复到版本 v${confirm.versionNo}`, 'success')
        void reloadList()
      }
      setConfirm(null)
    } catch (err) {
      showToast(errorMessage(err, '操作失败'), 'error')
      setConfirm(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="row row--wrap" style={{ marginBottom: 14 }}>
        <button type="button" className="btn btn--sm" onClick={() => navigate('/parent/textbooks')}>
          ← 返回教材库
        </button>
      </div>

      <div className="section-head" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <h1 className="page-title" style={{ wordBreak: 'break-all' }}>
            {tb.title}
          </h1>
          <div className="row row--wrap" style={{ marginTop: 10 }}>
            <span className="badge badge--lilac">{subjectLabel(tb.subject)}</span>
            <span className="badge badge--gray">
              {EDU_STAGE_LABEL[normalizeStage(tb.stage)]}·{gradeLabelOf(tb.stage, tb.grade)}
            </span>
            <span className="chip">{FILE_TYPE_LABEL[tb.fileType] ?? tb.fileType}</span>
            <span className="chip">{formatBytes(tb.fileSize)}</span>
            <span className="chip">当前版本 v{tb.currentVersion}</span>
            <span className="chip">{tb.fileName}</span>
          </div>
        </div>
        <div className="row row--wrap">
          <button type="button" className="btn btn--primary" onClick={() => void handleExport()}>
            导出分析报告
          </button>
          <button
            type="button"
            className="btn"
            disabled={parsing}
            onClick={() =>
              setConfirm({
                kind: 'reparse',
                message:
                  tb.fileType === 'ai'
                    ? '将按现有大纲重新调用模型生成每个单元的详细讲解内容（会覆盖当前的讲解文本）。生成前会自动备份数据。'
                    : `将基于原文件重新解析，并生成新版本 v${tb.currentVersion + 1}。\n当前版本的解析结果仍会保留，可随时恢复。解析前会自动备份数据。`
              })
            }
          >
            {tb.fileType === 'ai' ? '重新生成讲解' : '重新解析'}
          </button>
          <button
            type="button"
            className="btn btn--danger"
            onClick={() =>
              setConfirm({
                kind: 'delete',
                message: `将把《${tb.title}》移到回收站（不会删除原文件与历史版本），之后可在教材库底部恢复。删除前会自动备份数据。`
              })
            }
          >
            删除
          </button>
        </div>
      </div>

      {parsing ? (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="row row--between" style={{ marginBottom: 8 }}>
            <b>{tb.fileType === 'ai' ? '正在生成讲解内容…' : '正在解析教材…'}</b>
            <span className="muted small">{latestJob?.progressText ?? '准备中'}</span>
          </div>
          <div className="progress">
            <div className="progress__bar" style={{ width: `${Math.max(4, Math.round((latestJob?.progress ?? 0.03) * 100))}%` }} />
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            解析完成后页面会自动刷新。可以离开本页面，解析任务会在后台继续进行。
          </p>
        </div>
      ) : null}

      {tb.parseStatus === 'failed' ? (
        <div className="alert alert--error" style={{ marginBottom: 20 }}>
          <div className="grow">
            <b>解析失败：</b>
            {tb.parseError ?? '未知原因'}
          </div>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() =>
              setConfirm({
                kind: 'reparse',
                message: '将重新解析这份教材，并生成新版本。解析前会自动备份数据。'
              })
            }
          >
            重试解析
          </button>
        </div>
      ) : null}

      {report ? (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="section-head">
            <h2 className="section-title">分析概览</h2>
            <div className="row row--wrap">
              {report.modelEnhanced ? (
                <span className="badge badge--lilac">AI 辅助提取 · 已核对教材出处</span>
              ) : (
                <span className="badge badge--gray">本地规则分析</span>
              )}
              {report.stats.ocrUsed ? <span className="badge badge--sun">图片文字识别</span> : null}
            </div>
          </div>
          {report.summary ? <p style={{ marginBottom: 12, lineHeight: 1.75 }}>{report.summary}</p> : null}
          <div className="row row--wrap" style={{ gap: 8 }}>
            <span className="chip">页数 {report.stats.pages}</span>
            <span className="chip">章节 {report.stats.chapters}</span>
            <span className="chip">段落 {report.stats.paragraphs}</span>
            <span className="chip">文本块 {report.stats.chunks}</span>
            <span className="chip">知识点 {report.stats.kps}</span>
            <span className="chip">生成于 {formatDateTime(report.generatedAt)}</span>
          </div>
          {report.warnings.length > 0 ? (
            <div className="alert alert--warn" style={{ marginTop: 12 }}>
              <div>
                {report.warnings.map((w, i) => (
                  <div key={i}>· {w}</div>
                ))}
              </div>
            </div>
          ) : null}
          <p className="hint" style={{ marginTop: 10 }}>
            所有知识点均标注了教材出处（页码/段落/原文摘录）。标注为「待管理员审核」的内容由规则或模型提取，建议管理员核对后再用于出题。
          </p>
        </div>
      ) : null}

      <div className="detail-grid">
        <div className="card">
          <div className="section-head">
            <h2 className="section-title">章节目录（{detail.chapters.length}）</h2>
          </div>
          {detail.chapters.length === 0 ? (
            <div className="empty">暂无章节</div>
          ) : (
            <div className="col" style={{ gap: 2 }}>
              {detail.chapters.map((c) => {
                const range = pageRangeLabel(c.pageStart, c.pageEnd)
                return (
                  <div key={c.id} className="chapter-item" style={{ paddingLeft: 8 + (c.level - 1) * 16 }}>
                    <span className="faint small" style={{ width: 20, flexShrink: 0, paddingTop: 1 }}>
                      {c.level === 1 ? '▸' : '·'}
                    </span>
                    <div className="grow">
                      <div className="chapter-item__title">{c.title}</div>
                      <div className="chapter-item__meta">
                        {range ? `${range} · ` : ''}
                        {c.paragraphCount} 段
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="card">
          <div className="section-head">
            <h2 className="section-title">知识点与教材出处（{detail.kps.length}）</h2>
          </div>
          {detail.kps.length === 0 ? (
            <div className="empty">暂未提取到知识点</div>
          ) : (
            <div className="col" style={{ gap: 12 }}>
              {detail.kps.map((kp) => {
                const loc: string[] = []
                if (kp.ref?.page != null) loc.push(`第 ${kp.ref.page} 页`)
                if (kp.ref?.paragraph != null) loc.push(`第 ${kp.ref.paragraph} 段`)
                return (
                  <div key={kp.id} className="kp-card">
                    <div className="row row--wrap row--between">
                      <span className="kp-card__name">{kp.name}</span>
                      <div className="row row--wrap" style={{ gap: 6 }}>
                        <span className={`badge ${kp.origin === 'ai_inferred' ? 'badge--lilac' : 'badge--gray'}`}>
                          {kp.origin === 'ai_inferred' ? 'AI 提取 · 已核对出处' : '规则提取'}
                        </span>
                        <span className="badge badge--sun">待管理员审核</span>
                      </div>
                    </div>
                    <div className="faint small">
                      {kp.chapterTitle ? `所属章节：${kp.chapterTitle}` : '未关联章节'}
                      {loc.length > 0 ? ` · 出处：${loc.join(' · ')}` : ' · 出处：章节标题'}
                    </div>
                    {kp.description ? <div className="muted small">{kp.description}</div> : null}
                    {kp.ref?.quote ? <div className="quote">原文：{kp.ref.quote}</div> : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <div className="section-head">
          <h2 className="section-title">版本历史（{detail.versions.length}）</h2>
          <span className="faint small">重新解析会生成新版本；恢复旧版本前会自动备份当前数据</span>
        </div>
        <div className="col" style={{ gap: 8 }}>
          {detail.versions.map((v) => (
            <div key={v.id} className="row row--between row--wrap" style={{ padding: '10px 4px' }}>
              <div className="grow">
                <div className="row row--wrap">
                  <b>v{v.versionNo}</b>
                  {v.isCurrent ? <span className="badge badge--mint">当前版本</span> : null}
                  {!v.hasSnapshot ? <span className="badge badge--gray">无解析快照</span> : null}
                  <span className="muted small">{v.changeSummary ?? '解析结果'}</span>
                </div>
                <div className="faint small">创建于 {formatDateTime(v.createdAt)}</div>
              </div>
              <button
                type="button"
                className="btn btn--sm"
                disabled={!v.hasSnapshot || v.isCurrent || parsing}
                onClick={() =>
                  setConfirm({
                    kind: 'restoreVersion',
                    versionId: v.id,
                    versionNo: v.versionNo,
                    message: `将把《${tb.title}》的章节、知识点与文本块恢复到版本 v${v.versionNo} 的解析结果。\n当前版本仍保留在版本历史中，可再次切换。恢复前会自动备份数据。`
                  })
                }
              >
                恢复到此版本
              </button>
            </div>
          ))}
        </div>
      </div>

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.kind === 'delete' ? '确认删除教材' : confirm?.kind === 'reparse' ? '确认重新解析' : '确认恢复版本'}
        message={confirm?.message ?? ''}
        confirmText={confirm?.kind === 'delete' ? '删除' : confirm?.kind === 'reparse' ? '开始重新解析' : '恢复到此版本'}
        danger={confirm?.kind === 'delete'}
        busy={busy}
        onConfirm={() => void handleConfirm()}
        onCancel={() => {
          if (!busy) setConfirm(null)
        }}
      />
    </div>
  )
}