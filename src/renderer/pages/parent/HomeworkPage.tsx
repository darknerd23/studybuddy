import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CAUSE_TAGS, type CauseCode } from '@shared/enums'
import type {
  HomeworkBatchDetailDTO,
  HomeworkBatchStatus,
  HomeworkBatchSummaryDTO,
  HomeworkPageDTO,
  HomeworkQuestionDTO
} from '@shared/types'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'

const STATUS_LABEL: Record<HomeworkBatchStatus, string> = {
  processing: '正在分析…',
  completed: '分析完成',
  partial: '部分照片需重拍',
  needs_retake: '需要重拍',
  failed: '分析失败'
}

const STATUS_CLASS: Record<HomeworkBatchStatus, string> = {
  processing: 'badge badge--lilac',
  completed: 'badge badge--good',
  partial: 'badge badge--warn',
  needs_retake: 'badge badge--warn',
  failed: 'badge badge--coral'
}

const ISSUE_LABEL: Record<string, string> = {
  too_blurry: '画面模糊',
  too_dark: '光线过暗',
  too_bright: '光线过强',
  glare: '画面反光',
  low_resolution: '分辨率偏低',
  unknown_quality: '无法自动判断清晰度'
}

function toFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const encoded = normalized
    .split('/')
    .map((seg, idx) => (idx === 0 && seg.endsWith(':') ? seg : encodeURIComponent(seg)))
    .join('/')
  return `file:///${encoded}`
}

function confidenceLabel(n: number): string {
  return `${Math.round(n * 100)}%`
}

/** 作业照片：上传 → 本地质量检测/OCR → 管理员审核低置信度题目 → 隐私授权与数据管理 */
export function HomeworkPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [batches, setBatches] = useState<HomeworkBatchSummaryDTO[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<HomeworkBatchDetailDTO | null>(null)
  const [kps, setKps] = useState<{ id: string; name: string }[]>([])
  const [cloudAllowed, setCloudAllowed] = useState(false)
  const [cloudLoaded, setCloudLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<HomeworkBatchSummaryDTO | null>(null)
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({})
  const [drafts, setDrafts] = useState<Record<string, { isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }>>({})
  const pollRef = useRef<number | null>(null)

  const loadList = useCallback(async (preferId?: string | null) => {
    try {
      const list = await api.homeworkList()
      setBatches(list)
      setSelectedId((prev) => {
        const target = preferId ?? prev
        if (target && list.some((b) => b.id === target)) return target
        return list[0]?.id ?? null
      })
      return list
    } catch (err) {
      showToast(errorMessage(err, '加载作业记录失败'), 'error')
      return []
    }
  }, [showToast])

  const loadDetail = useCallback(async (id: string) => {
    try {
      const d = await api.homeworkGet(id)
      setDetail(d)
      return d
    } catch (err) {
      setDetail(null)
      showToast(errorMessage(err, '加载作业详情失败'), 'error')
      return null
    }
  }, [showToast])

  // 首次加载：授权设置、知识点下拉、批次列表
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const [settings, graph, list] = await Promise.all([
          api.settingsGetAll(),
          api.knowledgeGraph({}),
          api.homeworkList()
        ])
        if (!alive) return
        setCloudAllowed(settings.homework_cloud_allowed === true)
        setCloudLoaded(true)
        setKps(graph.nodes.map((n) => ({ id: n.kpId, name: n.name })))
        setBatches(list)
        setSelectedId(list[0]?.id ?? null)
      } catch (err) {
        showToast(errorMessage(err, '加载作业照片页面失败'), 'error')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [showToast])

  // 选中批次后加载详情
  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    setDrafts({})
    setBrokenThumbs({})
    void loadDetail(selectedId)
  }, [selectedId, loadDetail])

  // 有批次正在分析时轮询刷新（分析在后台队列里完成）
  const anyProcessing = batches.some((b) => b.status === 'processing') || detail?.status === 'processing'
  useEffect(() => {
    if (!anyProcessing) return
    pollRef.current = window.setInterval(() => {
      void loadList().then((list) => {
        const target = selectedId && list.some((b) => b.id === selectedId) ? selectedId : list[0]?.id
        if (target && target === selectedId) void loadDetail(target)
      })
    }, 1200)
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current)
    }
  }, [anyProcessing, selectedId, loadList, loadDetail])

  const handleUpload = async (): Promise<void> => {
    if (busy) return
    setBusy('upload')
    try {
      const res = await api.homeworkPickAndImport()
      if (!res) return
      if (res.imported === 0) {
        showToast(res.warnings[0] ?? '没有新增照片', 'info')
        return
      }
      showToast(`已导入 ${res.imported} 张照片，正在本机分析，请稍候…`, 'success')
      const list = await loadList(res.batch?.id ?? null)
      if (res.batch?.id) {
        setSelectedId(res.batch.id)
        void loadDetail(res.batch.id)
      } else if (list[0]) {
        setSelectedId(list[0].id)
      }
    } catch (err) {
      showToast(errorMessage(err, '上传作业照片失败'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const toggleCloud = async (next: boolean): Promise<void> => {
    setCloudAllowed(next)
    try {
      await api.settingsSet('homework_cloud_allowed', next)
      showToast(
        next
          ? '已开启云端分析授权：识别出的文字可发送给云端模型（照片本身不上传），可随时关闭'
          : '已关闭云端分析授权：作业只在本机处理，照片与文字都不会上传',
        'success'
      )
    } catch (err) {
      setCloudAllowed(!next)
      showToast(errorMessage(err, '保存授权设置失败'), 'error')
    }
  }

  const handleReprocess = async (): Promise<void> => {
    if (!detail || busy) return
    setBusy('reprocess')
    try {
      await api.homeworkReprocess(detail.id)
      showToast('已重新开始分析，请稍候…', 'info')
      await loadList(detail.id)
      await loadDetail(detail.id)
    } catch (err) {
      showToast(errorMessage(err, '重新分析失败'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleExport = async (): Promise<void> => {
    if (!detail || busy) return
    setBusy('export')
    try {
      const res = await api.homeworkExport(detail.id)
      if (res.canceled) return
      showToast(`已导出作业分析数据：${res.path ?? ''}`, 'success')
    } catch (err) {
      showToast(errorMessage(err, '导出失败'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleDelete = async (): Promise<void> => {
    const target = confirmDelete
    if (!target || busy) return
    setBusy('delete')
    try {
      await api.homeworkDelete(target.id)
      setConfirmDelete(null)
      showToast('已删除该批次的照片与分析数据', 'success')
      const list = await loadList(null)
      setSelectedId(list[0]?.id ?? null)
    } catch (err) {
      showToast(errorMessage(err, '删除失败'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleReview = async (q: HomeworkQuestionDTO, action: 'approve' | 'reject'): Promise<void> => {
    if (busy) return
    setBusy(q.id + action)
    try {
      if (action === 'reject') {
        await api.homeworkReview({ questionId: q.id, action: 'reject', reason: '管理员审核时忽略' })
        showToast('已忽略这道题，不会进入错题本', 'info')
      } else {
        const draft = drafts[q.id] ?? {
          isCorrect: q.isCorrect,
          kpId: q.kpId ?? kps[0]?.id ?? '',
          causeCode: (q.causeCode ?? '') as CauseCode | ''
        }
        if (draft.isCorrect === null) {
          showToast('请先选择“学生做错了”或“学生做对了”', 'error')
          setBusy(null)
          return
        }
        if (draft.isCorrect === false && !draft.kpId) {
          showToast('收录错题前请选择所属知识点', 'error')
          setBusy(null)
          return
        }
        const updated = await api.homeworkReview({
          questionId: q.id,
          action: 'approve',
          isCorrect: draft.isCorrect,
          kpId: draft.isCorrect ? q.kpId ?? undefined : draft.kpId || undefined,
          causeCode: draft.isCorrect ? null : draft.causeCode || null,
          reason: '管理员审核确认'
        })
        showToast(
          updated.isCorrect
            ? '已确认答对，不收录错题'
            : '已确认做错并收录到错题本（相同题目会自动合并）',
          'success'
        )
      }
      if (detail) {
        await loadDetail(detail.id)
        await loadList(detail.id)
      }
    } catch (err) {
      showToast(errorMessage(err, '审核操作失败，请重试'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const draftOf = (q: HomeworkQuestionDTO) =>
    drafts[q.id] ?? {
      isCorrect: q.isCorrect,
      kpId: q.kpId ?? '',
      causeCode: (q.causeCode ?? '') as CauseCode | ''
    }
  const updateDraft = (q: HomeworkQuestionDTO, patch: Partial<{ isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }>): void => {
    setDrafts((prev) => ({ ...prev, [q.id]: { ...draftOf(q), ...patch } }))
  }

  const pendingTotal = useMemo(() => batches.reduce((acc, b) => acc + b.pendingCount, 0), [batches])

  return (
    <div className="report-page hw-wrap">
      <div className="row row--between row--wrap">
        <div>
          <h1 className="page-title">作业照片</h1>
          <p className="page-desc">
            上传学生写完的作业照片，本机自动检查清晰度、识别题目并给出分析建议；识别不确定的地方会先交给你确认，确认之前不会进入错题本。
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={handleUpload} disabled={busy !== null}>
          {busy === 'upload' ? <span className="spinner spinner--light" /> : '＋'} 上传作业照片
        </button>
      </div>

      <section className="card hw-privacy">
        <div className="hw-privacy__text">
          <strong>隐私保护</strong>
          <p className="muted small">
            照片默认只保存在本机，不会上传云端。关闭下方授权时，即使配置了云端模型，作业也只走本地质量检测 + OCR +
            本地规则拆分。开启授权后，只有识别出的文字（不包含照片）会发送给模型分析，可随时关闭。你可以导出或删除任意批次的照片与分析数据。
          </p>
        </div>
        <label className="hw-switch">
          <input
            type="checkbox"
            checked={cloudAllowed}
            disabled={!cloudLoaded}
            onChange={(e) => void toggleCloud(e.target.checked)}
          />
          <span className="hw-switch__track" aria-hidden="true" />
          <span className="hw-switch__label">
            {cloudAllowed ? '已授权云端分析（仅文字）' : '仅在本机处理（默认）'}
          </span>
        </label>
      </section>

      {pendingTotal > 0 ? (
        <div className="alert alert--warn" role="status">
          共有 {pendingTotal} 道题等待管理员确认对错；确认之前它们不会进入学生的正式错题本。
        </div>
      ) : null}

      {loading ? (
        <div className="card hw-empty">
          <span className="spinner" /> 正在加载作业记录…
        </div>
      ) : batches.length === 0 ? (
        <div className="card hw-empty">
          <div className="hw-empty__icon">▧</div>
          <h3>还没有上传过作业照片</h3>
          <p className="muted">
            点击右上角“上传作业照片”，一次可选择多张 jpg / png / webp / bmp 图片（单张不超过 20MB）。
            <br />
            照片模糊、过暗、反光或分辨率太低时，会提示重拍，避免把看不清的内容误判成错题。
          </p>
        </div>
      ) : (
        <div className="hw-layout">
          <aside className="hw-batches">
            {batches.map((b) => (
              <button
                key={b.id}
                type="button"
                className={`hw-batch${b.id === selectedId ? ' hw-batch--active' : ''}`}
                onClick={() => setSelectedId(b.id)}
              >
                <div className="hw-batch__title">{b.title}</div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
                  <span className={STATUS_CLASS[b.status]}>{STATUS_LABEL[b.status]}</span>
                  {b.pendingCount > 0 ? <span className="badge badge--warn">待审核 {b.pendingCount}</span> : null}
                </div>
                <div className="muted small">
                  {b.photoCount} 张照片 · {b.questionCount} 道题 · 自动/确认错题 {b.autoMistakeCount}
                </div>
                <div className="muted small">{b.homeworkDate ?? b.createdAt.slice(0, 10)}</div>
              </button>
            ))}
          </aside>

          <section className="hw-detail">
            {detail ? (
              <>
                <div className="card hw-detail__head">
                  <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <h3 className="section-title" style={{ marginBottom: 4 }}>
                        {detail.title}
                      </h3>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <span className={STATUS_CLASS[detail.status]}>{STATUS_LABEL[detail.status]}</span>
                        <span className="muted small">
                          {detail.photoCount} 张照片 · {detail.questionCount} 道题 · 待审核 {detail.pendingCount} · 错题{' '}
                          {detail.autoMistakeCount}
                        </span>
                        {detail.grading ? (
                          <span className="muted small">
                            引擎：{detail.grading.engine === 'ai-ocr' ? `AI 分析（${detail.grading.modelUsed ?? '模型'}）` : '本地 OCR + 规则'}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={handleReprocess}
                        disabled={busy !== null || detail.status === 'processing'}
                      >
                        {busy === 'reprocess' ? <span className="spinner" /> : null}
                        重新分析
                      </button>
                      <button type="button" className="btn btn--sm" onClick={handleExport} disabled={busy !== null}>
                        {busy === 'export' ? <span className="spinner" /> : null}
                        导出数据
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        onClick={() => setConfirmDelete(detail)}
                        disabled={busy !== null}
                      >
                        删除照片与数据
                      </button>
                    </div>
                  </div>
                  {detail.grading && detail.grading.warnings.length > 0 ? (
                    <ul className="hw-warnings">
                      {detail.grading.warnings.map((w, i) => (
                        <li key={i}>· {w}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                {detail.pages.map((p) => (
                  <PageCard
                    key={p.id}
                    page={p}
                    kps={kps}
                    broken={!!brokenThumbs[p.id]}
                    onBroken={() => setBrokenThumbs((prev) => ({ ...prev, [p.id]: true }))}
                    draftOf={draftOf}
                    updateDraft={updateDraft}
                    onReview={handleReview}
                    busy={busy}
                  />
                ))}
              </>
            ) : (
              <div className="card hw-empty">
                <p className="muted">请选择左侧的一个作业批次查看详情，或上传新的作业照片。</p>
              </div>
            )}
          </section>
        </div>
      )}

      {confirmDelete ? (
        <div className="modal-mask" onClick={() => (busy ? undefined : setConfirmDelete(null))}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">删除作业照片与数据？</h3>
            <p className="muted" style={{ lineHeight: 1.7, marginBottom: 16 }}>
              将永久删除批次「{confirmDelete.title}」的 {confirmDelete.photoCount} 张本地照片、OCR 文本与分析结果，
              仅由该批作业生成的错题也会从错题本中移除。删除前会自动备份数据库，但照片文件无法恢复。
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setConfirmDelete(null)} disabled={busy !== null}>
                取消
              </button>
              <button type="button" className="btn btn--danger" onClick={handleDelete} disabled={busy !== null}>
                {busy === 'delete' ? <span className="spinner spinner--light" /> : null}
                确认删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PageCard(props: {
  page: HomeworkPageDTO
  kps: { id: string; name: string }[]
  broken: boolean
  onBroken: () => void
  draftOf: (q: HomeworkQuestionDTO) => { isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }
  updateDraft: (q: HomeworkQuestionDTO, patch: Partial<{ isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }>) => void
  onReview: (q: HomeworkQuestionDTO, action: 'approve' | 'reject') => Promise<void>
  busy: string | null
}): React.ReactElement {
  const { page, kps, broken, onBroken, draftOf, updateDraft, onReview, busy } = props
  return (
    <div className="card hw-page">
      <div className="hw-page__top">
        <div className="hw-thumb-wrap">
          {broken || !page.filePath ? (
            <div className="hw-thumb hw-thumb--ph">
              <span>▧</span>
              <small>照片已在本机保存</small>
            </div>
          ) : (
            <img className="hw-thumb" src={toFileUrl(page.filePath)} alt={`第 ${page.pageOrder + 1} 张作业照片`} onError={onBroken} />
          )}
        </div>
        <div className="hw-page__info">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>第 {page.pageOrder + 1} 张</strong>
            {page.recognitionStatus === 'recognized' ? <span className="badge badge--good">已识别</span> : null}
            {page.recognitionStatus === 'needs_retake' ? <span className="badge badge--warn">建议重拍</span> : null}
            {page.recognitionStatus === 'failed_ocr' ? <span className="badge badge--coral">识别失败</span> : null}
            {page.recognitionStatus === 'pending' ? <span className="badge badge--lilac">等待分析</span> : null}
            {typeof page.ocrConfidence === 'number' ? (
              <span className="badge">OCR 置信度 {confidenceLabel(page.ocrConfidence)}</span>
            ) : null}
          </div>
          {page.quality && !page.quality.passed ? (
            <div className="alert alert--warn" style={{ marginTop: 10 }}>
              <strong>照片质量需要改进：</strong>
              {page.quality.issues.map((code) => ISSUE_LABEL[code] ?? code).join('、')}
              {page.quality.advice ? <div style={{ marginTop: 4 }}>{page.quality.advice}</div> : null}
            </div>
          ) : null}
          {page.recognitionStatus === 'failed_ocr' && page.ocrError ? (
            <div className="alert alert--error" style={{ marginTop: 10 }}>
              {page.ocrError}
            </div>
          ) : null}
          {page.quality?.passed && page.recognitionStatus === 'recognized' ? (
            <div className="muted small" style={{ marginTop: 8 }}>
              清晰度检测通过 · 共识别出 {page.questions.length} 道题
            </div>
          ) : null}
          {page.ocrText ? (
            <details className="hw-ocr">
              <summary>查看识别出的原始文字</summary>
              <pre>{page.ocrText}</pre>
            </details>
          ) : null}
        </div>
      </div>

      {page.questions.length > 0 ? (
        <div className="hw-questions">
          {page.questions.map((q, idx) => (
            <QuestionCard
              key={q.id}
              index={idx + 1}
              q={q}
              kps={kps}
              draft={draftOf(q)}
              updateDraft={updateDraft}
              onReview={onReview}
              busy={busy}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function QuestionCard(props: {
  index: number
  q: HomeworkQuestionDTO
  kps: { id: string; name: string }[]
  draft: { isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }
  updateDraft: (q: HomeworkQuestionDTO, patch: Partial<{ isCorrect: boolean | null; kpId: string; causeCode: CauseCode | '' }>) => void
  onReview: (q: HomeworkQuestionDTO, action: 'approve' | 'reject') => Promise<void>
  busy: string | null
}): React.ReactElement {
  const { index, q, kps, draft, updateDraft, onReview, busy } = props
  const pending = q.reviewStatus === 'pending_parent'
  const highConfidence = q.confidence >= 0.8
  return (
    <div className={`hw-q${pending ? ' hw-q--pending' : ''}`}>
      <div className="hw-q__head">
        <span className="hw-q__no">第 {index} 题</span>
        <span className={highConfidence ? 'badge badge--good' : 'badge badge--warn'}>
          置信度 {confidenceLabel(q.confidence)}
        </span>
        {q.reviewStatus === 'pending_parent' ? <span className="badge badge--warn">待管理员确认</span> : null}
        {q.reviewStatus === 'auto_approved' ? <span className="badge badge--lilac">高置信度自动通过</span> : null}
        {q.reviewStatus === 'approved' ? <span className="badge badge--good">管理员已确认</span> : null}
        {q.reviewStatus === 'rejected' ? <span className="badge">已忽略</span> : null}
        {q.kpName ? <span className="badge">{q.kpName}</span> : null}
      </div>
      <div className="hw-q__stem">{q.questionText}</div>
      {q.studentAnswer || q.correctAnswer ? (
        <div className="hw-q__answers">
          {q.studentAnswer ? (
            <span>
              <strong>学生作答：</strong>
              {q.studentAnswer}
            </span>
          ) : null}
          {q.correctAnswer ? (
            <span>
              <strong>参考答案：</strong>
              {q.correctAnswer}
            </span>
          ) : null}
        </div>
      ) : null}
      {q.suggestion ? <div className="hw-q__tip">💡 {q.suggestion}</div> : null}
      {q.gradingBasis ? <div className="muted small">{q.gradingBasis}</div> : null}

      {pending ? (
        <div className="hw-q__review">
          <div className="hw-q__row">
            <span className="hw-q__label">学生这道题：</span>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className={`hw-choice${draft.isCorrect === false ? ' hw-choice--wrong' : ''}`}
                onClick={() => updateDraft(q, { isCorrect: false, causeCode: draft.causeCode || 'method_missing' })}
              >
                ✗ 做错了
              </button>
              <button
                type="button"
                className={`hw-choice${draft.isCorrect === true ? ' hw-choice--right' : ''}`}
                onClick={() => updateDraft(q, { isCorrect: true })}
              >
                ✓ 做对了
              </button>
            </div>
          </div>
          {draft.isCorrect === false ? (
            <>
              <div className="hw-q__row">
                <span className="hw-q__label">所属知识点：</span>
                <select
                  className="input hw-select"
                  value={draft.kpId}
                  onChange={(e) => updateDraft(q, { kpId: e.target.value })}
                >
                  <option value="">请选择知识点</option>
                  {kps.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="hw-q__row">
                <span className="hw-q__label">错因（可选）：</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {CAUSE_TAGS.map((tag) => (
                    <button
                      key={tag.code}
                      type="button"
                      className={`pill${draft.causeCode === tag.code ? ' pill--active' : ''}`}
                      onClick={() => updateDraft(q, { causeCode: draft.causeCode === tag.code ? '' : (tag.code as CauseCode) })}
                    >
                      {tag.name}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void onReview(q, 'approve')}
              disabled={busy !== null || draft.isCorrect === null}
            >
              {busy === q.id + 'approve' ? <span className="spinner spinner--light" /> : null}
              保存审核结果
            </button>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => void onReview(q, 'reject')}
              disabled={busy !== null}
            >
              {busy === q.id + 'reject' ? <span className="spinner" /> : null}
              忽略这道题
            </button>
          </div>
        </div>
      ) : null}

      {!pending && q.reviewStatus === 'rejected' ? (
        <div className="muted small" style={{ marginTop: 8 }}>
          管理员已忽略该题，不会进入错题本。
        </div>
      ) : null}
      {!pending && q.reviewStatus !== 'rejected' ? (
        <div className="muted small" style={{ marginTop: 8 }}>
          {q.isCorrect === false
            ? q.mistakeId
              ? '已收录到错题本（相同题目会自动合并，不会重复堆积）。'
              : '已确认做错。'
            : '已确认答对，不收录错题。'}
        </div>
      ) : null}
    </div>
  )
}