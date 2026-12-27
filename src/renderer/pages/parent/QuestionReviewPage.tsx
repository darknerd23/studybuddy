import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  KnowledgeNodeDTO,
  QuestionAutoGenerateResultDTO,
  QuestionDTO,
  TextbookSummary
} from '@shared/types'
import type { Difficulty, MasteryLevel } from '@shared/enums'
import {
  DIFFICULTIES,
  DIFFICULTY_LABEL,
  MASTERY_LEVELS,
  MASTERY_LEVEL_LABEL,
  QUESTION_TYPE_LABEL,
  STAGE_LABEL
} from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']
const COUNT_PRESETS = [10, 20, 30, 50, 100]
const AUTO_PRESETS = [20, 40, 60, 80, 100]

function auditBadge(q: QuestionDTO): { cls: string; text: string } {
  switch (q.auditStatus) {
    case 'pending':
      return { cls: 'badge--sun', text: 'AI 生成 · 待管理员审核' }
    case 'approved':
      return { cls: 'badge--mint', text: '管理员已通过' }
    case 'rejected':
      return { cls: 'badge--coral', text: '已拒绝 / 被替换' }
    default:
      return { cls: 'badge--gray', text: '本地模板 · 自动通过' }
  }
}

function isCorrectOption(q: QuestionDTO, opt: string, index: number): boolean {
  if (q.type === 'single_choice' || q.type === 'true_false') return opt === q.answer
  if (q.type === 'multi_choice') {
    const letters = q.answer.split(',').map((s) => s.trim().toUpperCase())
    return letters.includes(OPTION_LETTERS[index])
  }
  return false
}

/** 管理端题目审核：一键自动编排、批量勾选/批量处理/永久删除，逐题审核与重新生成 */
export function QuestionReviewPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [questions, setQuestions] = useState<QuestionDTO[]>([])
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([])
  const [textbookId, setTextbookId] = useState('')
  const [audit, setAudit] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'auto'>('all')
  const [status, setStatus] = useState<'all' | 'approved' | 'disabled'>('all')
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [bulkBusy, setBulkBusy] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [genTextbookId, setGenTextbookId] = useState('')
  const [genCount, setGenCount] = useState(10)
  const [genDifficulty, setGenDifficulty] = useState<'auto' | Difficulty>('auto')
  const [genScope, setGenScope] = useState<'all' | 'progress' | 'chapter' | 'kp'>('all')
  const [genLevels, setGenLevels] = useState<MasteryLevel[]>(['not_started', 'weak'])
  const [genChapterIds, setGenChapterIds] = useState<string[]>([])
  const [genKpIds, setGenKpIds] = useState<string[]>([])
  const [graph, setGraph] = useState<KnowledgeNodeDTO[]>([])
  const [graphLoading, setGraphLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [genWarnings, setGenWarnings] = useState<string[]>([])

  const [autoOpen, setAutoOpen] = useState(false)
  const [autoCount, setAutoCount] = useState(40)
  const [autoAllBooks, setAutoAllBooks] = useState(true)
  const [autoBookIds, setAutoBookIds] = useState<string[]>([])
  const [autoRunning, setAutoRunning] = useState(false)
  const [autoResult, setAutoResult] = useState<QuestionAutoGenerateResultDTO | null>(null)

  // 打开弹窗或换教材时读取知识点（含掌握度与章节），用于「按学习进度 / 章节 / 手选」出题
  useEffect(() => {
    if (!modalOpen || !genTextbookId) {
      setGraph([])
      return
    }
    let alive = true
    setGraphLoading(true)
    api
      .knowledgeGraph({ textbookId: genTextbookId })
      .then((g) => {
        if (alive) setGraph(g.nodes)
      })
      .catch(() => {
        if (alive) setGraph([])
      })
      .finally(() => {
        if (alive) setGraphLoading(false)
      })
    return () => {
      alive = false
    }
  }, [modalOpen, genTextbookId])

  const chapters = useMemo(() => {
    const map = new Map<string, { id: string; title: string; count: number }>()
    for (const n of graph) {
      if (!n.chapterId) continue
      const item = map.get(n.chapterId) ?? { id: n.chapterId, title: n.chapterTitle ?? '未命名章节', count: 0 }
      item.count += 1
      map.set(n.chapterId, item)
    }
    return [...map.values()]
  }, [graph])

  const levelCount = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const n of graph) counts[n.mastery.level] = (counts[n.mastery.level] ?? 0) + 1
    return counts
  }, [graph])

  const scopeKpIds = useMemo(() => {
    if (genScope === 'progress') return graph.filter((n) => genLevels.includes(n.mastery.level)).map((n) => n.kpId)
    if (genScope === 'chapter') return graph.filter((n) => n.chapterId && genChapterIds.includes(n.chapterId)).map((n) => n.kpId)
    if (genScope === 'kp') return genKpIds
    return []
  }, [genScope, graph, genLevels, genChapterIds, genKpIds])

  useEffect(() => {
    api
      .textbookList()
      .then((list) => setTextbooks(list.filter((t) => !t.deletedAt)))
      .catch(() => undefined)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await api.questionList({
        textbookId: textbookId || undefined,
        auditStatus: audit === 'all' ? undefined : audit,
        status: status === 'all' ? undefined : status,
        limit: 100
      })
      setQuestions(rows)
      setSelected((prev) => prev.filter((id) => rows.some((q) => q.id === id)))
    } catch (err) {
      showToast(errorMessage(err, '加载题目失败'), 'error')
    } finally {
      setLoading(false)
    }
  }, [textbookId, audit, status, showToast])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (id: string, action: 'approve' | 'disable' | 'restore'): Promise<void> => {
    if (busyId) return
    setBusyId(id)
    try {
      await api.questionReview(id, action)
      showToast(action === 'approve' ? '已通过审核' : action === 'disable' ? '已停用该题' : '已重新启用', 'success')
      await load()
    } catch (err) {
      showToast(errorMessage(err, '操作失败，请重试'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const regenerate = async (id: string): Promise<void> => {
    if (busyId) return
    setBusyId(id)
    try {
      const batch = await api.questionRegenerate(id)
      showToast(`已重新生成 ${batch.questions.length} 道新题，旧题已停用`, 'success')
      await load()
    } catch (err) {
      showToast(errorMessage(err, '重新生成失败，请稍后再试'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const openGenerate = (): void => {
    const parsed = textbooks.find((t) => t.parseStatus === 'done')
    setGenTextbookId(parsed?.id ?? '')
    setGenCount(10)
    setGenDifficulty('auto')
    setGenScope('all')
    setGenLevels(['not_started', 'weak'])
    setGenChapterIds([])
    setGenKpIds([])
    setGenWarnings([])
    setModalOpen(true)
  }

  const doGenerate = async (): Promise<void> => {
    if (!genTextbookId || generating) return
    if (genScope !== 'all' && scopeKpIds.length === 0) {
      showToast('请先选中至少一个知识点（或换一种出题范围）', 'info')
      return
    }
    setGenerating(true)
    setGenWarnings([])
    try {
      const batch = await api.questionGenerate({
        textbookId: genTextbookId,
        count: genCount,
        difficulty: genDifficulty,
        kpIds: genScope === 'all' ? undefined : scopeKpIds
      })
      showToast(
        `已生成 ${batch.questions.length} 道题（${batch.modelUsed ? 'AI 出题' : '本地模板'}），AI 题目请审核后再给学生练习`,
        'success'
      )
      setGenWarnings(batch.warnings)
      if (batch.warnings.length === 0) setModalOpen(false)
      await load()
    } catch (err) {
      showToast(errorMessage(err, '生成题目失败'), 'error')
    } finally {
      setGenerating(false)
    }
  }

  const openAuto = (): void => {
    setAutoCount(40)
    setAutoAllBooks(true)
    setAutoBookIds([])
    setAutoResult(null)
    setAutoOpen(true)
  }

  const runAuto = async (): Promise<void> => {
    if (autoRunning) return
    if (!autoAllBooks && autoBookIds.length === 0) {
      showToast('请至少选一本教材，或改成「全部已解析教材」', 'info')
      return
    }
    setAutoRunning(true)
    setAutoResult(null)
    try {
      const res = await api.questionAutoGenerate({
        count: autoCount,
        textbookIds: autoAllBooks ? undefined : autoBookIds
      })
      setAutoResult(res)
      showToast(`已按教材顺序自动编排 ${res.questions} 道题，覆盖 ${res.kpCount} 个知识点`, 'success')
      await load()
    } catch (err) {
      showToast(errorMessage(err, '自动出题失败'), 'error')
    } finally {
      setAutoRunning(false)
    }
  }

  const toggleSelect = (id: string): void => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const selectAll = (): void => setSelected(questions.map((q) => q.id))
  const selectPending = (): void =>
    setSelected(questions.filter((q) => q.status === 'approved' && q.auditStatus === 'pending').map((q) => q.id))
  const selectDisabled = (): void => setSelected(questions.filter((q) => q.status === 'disabled').map((q) => q.id))

  const runBulk = async (action: 'approve' | 'disable' | 'restore'): Promise<void> => {
    if (selected.length === 0 || bulkBusy) return
    setBulkBusy(true)
    try {
      const res = await api.questionBulkReview({ ids: selected, action })
      const label = action === 'approve' ? '通过审核' : action === 'disable' ? '停用' : '重新启用'
      showToast(`已${label} ${res.done} 道题${res.failed > 0 ? `，${res.failed} 道失败` : ''}`, res.failed > 0 ? 'info' : 'success')
      setSelected([])
      await load()
    } catch (err) {
      showToast(errorMessage(err, '批量操作失败'), 'error')
    } finally {
      setBulkBusy(false)
    }
  }

  const runBulkDelete = async (): Promise<void> => {
    if (selected.length === 0 || bulkBusy) return
    const ok = window.confirm(
      `确定永久删除选中的 ${selected.length} 道题吗？\n只删除“已停用 / 已拒绝”的题；还在使用的题会被跳过（需先停用）。删除后无法恢复，但学生已有的答题记录和成绩不受影响。`
    )
    if (!ok) return
    setBulkBusy(true)
    try {
      const res = await api.questionDelete(selected)
      showToast(
        `已永久删除 ${res.deleted} 道题${res.skipped > 0 ? `，${res.skipped} 道仍在使用已跳过（先停用再删除）` : ''}`,
        res.skipped > 0 ? 'info' : 'success'
      )
      setSelected([])
      await load()
    } catch (err) {
      showToast(errorMessage(err, '删除失败'), 'error')
    } finally {
      setBulkBusy(false)
    }
  }

  const parsedBooks = textbooks.filter((t) => t.parseStatus === 'done')
  const allChecked = questions.length > 0 && selected.length === questions.length

  return (
    <div>
      <div className="row row--between">
        <div>
          <h1 className="page-title">题目审核</h1>
          <p className="page-desc">
            AI 生成的题目都会核对教材原文出处并标注来源，默认“待管理员审核”；可一键按教材顺序批量出新题，再批量审核、停用或删除，学习端立即生效。
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            刷新
          </button>
          <button type="button" className="btn" onClick={openGenerate}>
            ＋ 生成练习题
          </button>
          <button type="button" className="btn btn--primary" onClick={openAuto}>
            ⚡ 一键自动出题
          </button>
        </div>
      </div>

      <div className="card card--tight" style={{ marginTop: 18 }}>
        <div className="row row--wrap">
          <label className="row small">
            <span className="label">教材</span>
            <select className="select" style={{ width: 240 }} value={textbookId} onChange={(e) => setTextbookId(e.target.value)}>
              <option value="">全部教材</option>
              {textbooks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          <label className="row small">
            <span className="label">来源 / 审核</span>
            <select
              className="select"
              style={{ width: 200 }}
              value={audit}
              onChange={(e) => setAudit(e.target.value as typeof audit)}
            >
              <option value="all">全部</option>
              <option value="pending">待管理员审核</option>
              <option value="approved">管理员已通过</option>
              <option value="rejected">已拒绝</option>
              <option value="auto">本地模板自动通过</option>
            </select>
          </label>
          <label className="row small">
            <span className="label">使用状态</span>
            <select className="select" style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="all">全部</option>
              <option value="approved">可练习</option>
              <option value="disabled">已停用</option>
            </select>
          </label>
          <span className="faint small">共 {questions.length} 道题</span>
        </div>

        <div className="row row--wrap" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--c-line)' }}>
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" checked={allChecked} onChange={() => (allChecked ? setSelected([]) : selectAll())} />
            <span>全选当前列表</span>
          </label>
          <button type="button" className="btn btn--sm" onClick={selectPending}>
            只选待审核
          </button>
          <button type="button" className="btn btn--sm" onClick={selectDisabled}>
            只选已停用
          </button>
          <button type="button" className="btn btn--sm" onClick={() => setSelected([])} disabled={selected.length === 0}>
            清空选择
          </button>
          <span className="faint small">已选 {selected.length} 道</span>
        </div>

        {selected.length > 0 ? (
          <div className="row row--wrap selection-bar" style={{ marginTop: 12 }}>
            <span className="small">
              <b>批量操作</b>（{selected.length} 道）
            </span>
            <button type="button" className="btn btn--sm btn--primary" disabled={bulkBusy} onClick={() => void runBulk('approve')}>
              批量通过审核
            </button>
            <button type="button" className="btn btn--sm" disabled={bulkBusy} onClick={() => void runBulk('disable')}>
              批量停用
            </button>
            <button type="button" className="btn btn--sm" disabled={bulkBusy} onClick={() => void runBulk('restore')}>
              批量重新启用
            </button>
            <button type="button" className="btn btn--sm btn--danger" disabled={bulkBusy} onClick={() => void runBulkDelete()}>
              永久删除
            </button>
            {bulkBusy ? <span className="spinner" /> : null}
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="empty" style={{ marginTop: 18 }}>
          <span className="spinner" /> 正在加载题目…
        </div>
      ) : questions.length === 0 ? (
        <div className="empty" style={{ marginTop: 18 }}>
          还没有符合条件的题目。点右上角「⚡ 一键自动出题」，按教材顺序一次配齐各章节的题，学习端就能直接开测。
        </div>
      ) : (
        <div className="col" style={{ gap: 14, marginTop: 18 }}>
          {questions.map((q) => {
            const ab = auditBadge(q)
            const busy = busyId === q.id
            const checked = selected.includes(q.id)
            return (
              <article key={q.id} className={`card qreview-card${checked ? ' qreview-card--picked' : ''}`}>
                <div className="row row--between row--wrap">
                  <div className="row row--wrap">
                    <label className="row small" style={{ gap: 6 }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleSelect(q.id)} />
                      <span className="faint small">选择</span>
                    </label>
                    <span className={`badge stage-badge stage-badge--${q.stage}`}>{STAGE_LABEL[q.stage]}</span>
                    <span className="badge badge--lilac">{QUESTION_TYPE_LABEL[q.type]}</span>
                    <span className="chip">{q.kpName ?? '未关联知识点'}</span>
                    <span className="chip">{DIFFICULTY_LABEL[q.difficulty]}</span>
                    <span className={`badge ${q.source === 'ai' ? 'badge--lilac' : 'badge--gray'}`}>
                      {q.source === 'ai' ? 'AI 出题' : '本地模板'}
                    </span>
                    <span className={`badge ${ab.cls}`}>{ab.text}</span>
                    {q.status === 'disabled' ? <span className="badge badge--coral">已停用</span> : null}
                    {q.auditStatus === 'pending' && q.status === 'approved' ? (
                      <span className="badge badge--sun">待审核期间仍可用于练习，建议尽快审核</span>
                    ) : null}
                  </div>
                  <span className="faint small">{q.createdAt.slice(0, 16).replace('T', ' ')}</span>
                </div>

                <div className="qreview-stem">{q.stem}</div>

                {q.options && q.options.length > 0 ? (
                  <div className="qreview-options">
                    {q.options.map((opt, i) => (
                      <div key={i} className={`qreview-opt ${isCorrectOption(q, opt, i) ? 'qreview-opt--correct' : ''}`}>
                        <b>{OPTION_LETTERS[i]}.</b> {opt}
                        {isCorrectOption(q, opt, i) ? <span className="badge badge--mint" style={{ marginLeft: 8 }}>答案</span> : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="qreview-answer">
                    <b>参考答案：</b>
                    {q.answer}
                  </div>
                )}

                {q.explanation ? (
                  <div className="muted small">
                    <b>解析：</b>
                    {q.explanation}
                  </div>
                ) : null}
                {q.textbookRef?.quote ? (
                  <div className="quote">
                    <b>教材出处</b>
                    {q.textbookRef.page != null ? `（第 ${q.textbookRef.page} 页）` : ''}：{q.textbookRef.quote}
                  </div>
                ) : (
                  <div className="alert alert--warn">这道题缺少教材出处引用，建议停用或重新生成。</div>
                )}

                <div className="row row--between row--wrap">
                  <span className="faint small">
                    {q.source === 'ai' ? 'AI 生成内容仅作辅助，请管理员结合教材核对后使用。' : '由本地规则根据教材原文生成，离线可用。'}
                  </span>
                  <div className="row row--wrap">
                    {q.status === 'approved' && q.auditStatus !== 'approved' && q.auditStatus !== 'auto' ? (
                      <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => void act(q.id, 'approve')}>
                        通过审核
                      </button>
                    ) : null}
                    {q.status === 'approved' ? (
                      <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void act(q.id, 'disable')}>
                        停用
                      </button>
                    ) : (
                      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void act(q.id, 'restore')}>
                        重新启用
                      </button>
                    )}
                    <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void regenerate(q.id)}>
                      {busy ? '处理中…' : '重新生成'}
                    </button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {autoOpen ? (
        <div className="modal-mask" onClick={() => (autoRunning ? undefined : setAutoOpen(false))}>
          <div className="modal modal--wide" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="modal-close" onClick={() => setAutoOpen(false)} disabled={autoRunning} aria-label="关闭">
              ×
            </button>
            <h3 className="modal-title">⚡ 一键自动出题</h3>
            <p className="muted small" style={{ marginBottom: 14, lineHeight: 1.7 }}>
              不用先手选范围：系统按教材和教辅的编排逻辑，一次性把各章节该练的题配齐，生成后学习端就能直接开测。
            </p>

            <div className="alert alert--mint" style={{ marginBottom: 14 }}>
              <b>编排规则</b>
              <ul style={{ margin: '6px 0 0 18px', padding: 0, lineHeight: 1.8 }}>
                <li>顺序：按教材导入顺序 → 章节顺序 → 知识点顺序铺开，先把前面章节的题补齐</li>
                <li>配量：每个知识点先保证 1 道，剩余题量优先给“还没练过 / 待加强”的知识点</li>
                <li>题型与难度：自动分层（热身 → 基础 → 进阶 → 挑战），单选/判断/填空/简答按学段混排</li>
                <li>出处：每题都带教材原文引用，重复内容自动去重，已停用的题不会回流</li>
              </ul>
            </div>

            {parsedBooks.length === 0 ? (
              <div className="alert alert--warn">还没有解析完成的教材，请先到「教材库」上传课本或让 AI 生成一本教材。</div>
            ) : (
              <div className="col" style={{ gap: 14 }}>
                <div className="field">
                  <span className="label">教材范围</span>
                  <div className="row row--wrap" style={{ gap: 8, marginBottom: 8 }}>
                    <button
                      type="button"
                      className={`btn btn--sm${autoAllBooks ? ' btn--primary' : ''}`}
                      onClick={() => setAutoAllBooks(true)}
                      disabled={autoRunning}
                    >
                      全部已解析教材
                    </button>
                    <button
                      type="button"
                      className={`btn btn--sm${!autoAllBooks ? ' btn--primary' : ''}`}
                      onClick={() => setAutoAllBooks(false)}
                      disabled={autoRunning}
                    >
                      指定教材
                    </button>
                  </div>
                  {!autoAllBooks ? (
                    <div className="scope-list">
                      {parsedBooks.map((t) => (
                        <label key={t.id} className="scope-opt">
                          <input
                            type="checkbox"
                            checked={autoBookIds.includes(t.id)}
                            disabled={autoRunning}
                            onChange={(e) =>
                              setAutoBookIds((prev) => (e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)))
                            }
                          />
                          <span>{t.title}</span>
                          <span className="faint small">（{t.kpCount} 个知识点）</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <div className="faint small">共 {parsedBooks.length} 本教材，按导入先后顺序编排。</div>
                  )}
                </div>

                <div className="field">
                  <span className="label">目标题量（5–100 道）</span>
                  <div className="row row--wrap" style={{ gap: 8 }}>
                    <input
                      className="input"
                      style={{ width: 110 }}
                      type="number"
                      min={5}
                      max={100}
                      value={autoCount}
                      disabled={autoRunning}
                      onChange={(e) => {
                        const next = Number(e.target.value)
                        setAutoCount(Number.isFinite(next) ? Math.max(5, Math.min(100, Math.round(next))) : 40)
                      }}
                    />
                    {AUTO_PRESETS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`btn btn--sm${autoCount === n ? ' btn--primary' : ''}`}
                        onClick={() => setAutoCount(n)}
                        disabled={autoRunning}
                      >
                        {n} 道
                      </button>
                    ))}
                  </div>
                  <span className="faint small">
                    题量大的时候会分几批生成（每批 ≤30 道），AI 出题可能需要 1–3 分钟，请耐心等待。
                  </span>
                </div>

                {autoResult ? (
                  <div className="alert alert--mint auto-result">
                    <div>
                      <b>
                        已生成 {autoResult.questions} 道题，覆盖 {autoResult.kpCount} 个知识点 / {autoResult.textbookCount} 本教材
                      </b>
                      （目标 {autoResult.target} 道，{autoResult.batches} 批，{autoResult.fallbackUsed ? '含本地模板兜底' : '全部由模型生成'}）
                    </div>
                    <div className="faint small" style={{ marginTop: 6 }}>
                      {autoResult.byTextbook.map((b) => `${b.title}：${b.count} 道`).join(' · ')}
                    </div>
                    {autoResult.plan.length > 0 ? (
                      <div className="faint small" style={{ marginTop: 6 }}>
                        前几章：{autoResult.plan.slice(0, 6).map((p) => `${p.chapterTitle ?? '未分章'}·${p.kpName}×${p.planned}`).join('；')}
                        {autoResult.plan.length > 6 ? '…' : ''}
                      </div>
                    ) : null}
                    {autoResult.warnings.length > 0 ? (
                      <ul style={{ margin: '8px 0 0 18px', padding: 0 }}>
                        {autoResult.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
              <button type="button" className="btn" onClick={() => setAutoOpen(false)} disabled={autoRunning}>
                {autoResult ? '完成' : '取消'}
              </button>
              {parsedBooks.length > 0 ? (
                <button type="button" className="btn btn--primary" onClick={() => void runAuto()} disabled={autoRunning}>
                  {autoRunning ? <span className="spinner spinner--light" /> : null}
                  {autoRunning ? '正在按教材顺序编排…' : autoResult ? '再生成一批' : '开始自动编排'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {modalOpen ? (
        <div className="modal-mask" onClick={() => (generating ? undefined : setModalOpen(false))}>
          <div className="modal modal--wide" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="modal-close" onClick={() => setModalOpen(false)} disabled={generating} aria-label="关闭">
              ×
            </button>
            <h3 className="modal-title">生成练习题</h3>
            <p className="muted small" style={{ marginBottom: 14, lineHeight: 1.7 }}>
              系统会从教材中检索知识点原文片段，优先调用已配置的模型出题（题目必须通过 JSON 校验与原文引用核对）；
              模型不可用或输出不合规时会自动降级为本地模板，离线也能出题。
            </p>
            {parsedBooks.length === 0 ? (
              <div className="alert alert--warn">还没有解析完成的教材，请先到「教材库」上传课本并等待解析完成。</div>
            ) : (
              <div className="col" style={{ gap: 14 }}>
                <div className="form-grid">
                  <label className="field">
                    <span className="label">选择教材</span>
                    <select
                      className="select"
                      value={genTextbookId}
                      onChange={(e) => {
                        setGenTextbookId(e.target.value)
                        setGenChapterIds([])
                        setGenKpIds([])
                      }}
                      disabled={generating}
                    >
                      {parsedBooks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}（{t.kpCount} 个知识点）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">题目难度</span>
                    <select
                      className="select"
                      value={genDifficulty}
                      onChange={(e) => setGenDifficulty(e.target.value as 'auto' | Difficulty)}
                      disabled={generating}
                    >
                      <option value="auto">自动（按学生掌握度分层：热身→基础→进阶→挑战）</option>
                      {DIFFICULTIES.map((d) => (
                        <option key={d} value={d}>
                          {DIFFICULTY_LABEL[d]}（全部按此难度出题）
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="field">
                  <span className="label">出题范围</span>
                  <div className="row row--wrap" style={{ gap: 8 }}>
                    {(
                      [
                        ['all', '整本教材'],
                        ['progress', '按学习进度'],
                        ['chapter', '按章节'],
                        ['kp', '手选知识点']
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={`btn btn--sm${genScope === key ? ' btn--primary' : ''}`}
                        onClick={() => setGenScope(key)}
                        disabled={generating}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {graphLoading ? (
                  <div className="faint small">
                    <span className="spinner" /> 正在读取教材知识点…
                  </div>
                ) : null}

                {genScope === 'progress' ? (
                  <div className="scope-box">
                    <div className="faint small" style={{ marginBottom: 6 }}>
                      按学生的学习进度挑范围：勾选哪一档，就从哪一档的知识点里出题
                    </div>
                    <div className="row row--wrap" style={{ gap: 10 }}>
                      {MASTERY_LEVELS.map((lv) => (
                        <label key={lv} className="scope-opt">
                          <input
                            type="checkbox"
                            checked={genLevels.includes(lv)}
                            disabled={generating}
                            onChange={(e) =>
                              setGenLevels((prev) => (e.target.checked ? [...new Set([...prev, lv])] : prev.filter((x) => x !== lv)))
                            }
                          />
                          <span>{MASTERY_LEVEL_LABEL[lv]}</span>
                          <span className="faint small">（{levelCount[lv] ?? 0} 个）</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ) : null}

                {genScope === 'chapter' ? (
                  <div className="scope-box">
                    <div className="row row--between" style={{ marginBottom: 6 }}>
                      <span className="faint small">勾选要出题的章节（可多选）</span>
                      <div className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={generating}
                          onClick={() => setGenChapterIds(chapters.map((c) => c.id))}
                        >
                          全选
                        </button>
                        <button type="button" className="btn btn--sm" disabled={generating} onClick={() => setGenChapterIds([])}>
                          清空
                        </button>
                      </div>
                    </div>
                    {chapters.length === 0 ? (
                      <div className="faint small">这本教材还没有识别到章节，可以改用「手选知识点」。</div>
                    ) : (
                      <div className="scope-list">
                        {chapters.map((c) => (
                          <label key={c.id} className="scope-opt">
                            <input
                              type="checkbox"
                              checked={genChapterIds.includes(c.id)}
                              disabled={generating}
                              onChange={(e) =>
                                setGenChapterIds((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)))
                              }
                            />
                            <span>{c.title}</span>
                            <span className="faint small">（{c.count} 个知识点）</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                {genScope === 'kp' ? (
                  <div className="scope-box">
                    <div className="row row--between" style={{ marginBottom: 6 }}>
                      <span className="faint small">勾选要出题的知识点（可多选，最多 200 个）</span>
                      <div className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={generating}
                          onClick={() => setGenKpIds(graph.map((n) => n.kpId))}
                        >
                          全选
                        </button>
                        <button type="button" className="btn btn--sm" disabled={generating} onClick={() => setGenKpIds([])}>
                          清空
                        </button>
                      </div>
                    </div>
                    {graph.length === 0 ? (
                      <div className="faint small">这本教材还没有知识点，请先到「知识图谱」看看解析结果。</div>
                    ) : (
                      <div className="scope-list">
                        {graph.map((n) => (
                          <label key={n.kpId} className="scope-opt">
                            <input
                              type="checkbox"
                              checked={genKpIds.includes(n.kpId)}
                              disabled={generating}
                              onChange={(e) =>
                                setGenKpIds((prev) => (e.target.checked ? [...prev, n.kpId] : prev.filter((x) => x !== n.kpId)))
                              }
                            />
                            <span>{n.name}</span>
                            <span className="faint small">
                              {n.chapterTitle ?? '未分章'} · {MASTERY_LEVEL_LABEL[n.mastery.level]} · 题库 {n.questionCount} 题
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                <div className="field">
                  <span className="label">题目数量（1–100 道）</span>
                  <div className="row row--wrap" style={{ gap: 8 }}>
                    <input
                      className="input"
                      style={{ width: 110 }}
                      type="number"
                      min={1}
                      max={100}
                      value={genCount}
                      disabled={generating}
                      onChange={(e) => {
                        const next = Number(e.target.value)
                        setGenCount(Number.isFinite(next) ? Math.max(1, Math.min(100, Math.round(next))) : 1)
                      }}
                    />
                    {COUNT_PRESETS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`btn btn--sm${genCount === n ? ' btn--primary' : ''}`}
                        onClick={() => setGenCount(n)}
                        disabled={generating}
                      >
                        {n} 道
                      </button>
                    ))}
                  </div>
                </div>

                <div className="alert alert--mint">
                  <div>
                    本次范围：
                    {genScope === 'all'
                      ? '整本教材（自动挑选最需要练的知识点）'
                      : scopeKpIds.length === 0
                        ? '还没勾选，请在上方选择'
                        : `${scopeKpIds.length} 个知识点`}
                    {' · '}难度：{genDifficulty === 'auto' ? '自动分层' : DIFFICULTY_LABEL[genDifficulty]}
                    {' · '}数量：{genCount} 道
                    {genCount >= 30 ? '（题量较大，AI 出题可能需要 1–2 分钟，请耐心等待）' : ''}
                  </div>
                </div>

                {genWarnings.length > 0 ? (
                  <div className="alert alert--warn">
                    <div>
                      <b>生成完成，但有以下提示：</b>
                      <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                        {genWarnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
              <button type="button" className="btn" onClick={() => setModalOpen(false)} disabled={generating}>
                关闭
              </button>
              {parsedBooks.length > 0 ? (
                <button type="button" className="btn btn--primary" onClick={() => void doGenerate()} disabled={generating || !genTextbookId}>
                  {generating ? <span className="spinner spinner--light" /> : null}
                  {generating ? '正在出题…' : '开始生成'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
