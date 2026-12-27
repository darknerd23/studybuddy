import { useCallback, useEffect, useMemo, useState } from 'react'
import type { KnowledgeGraphDTO, KnowledgeNodeDTO, TextbookSummary } from '@shared/types'
import { MASTERY_LEVEL_LABEL, subjectLabel } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'

function levelBadgeClass(level: KnowledgeNodeDTO['mastery']['level']): string {
  if (level === 'mastered') return 'badge--mint'
  if (level === 'learning') return 'badge--lilac'
  if (level === 'weak') return 'badge--coral'
  return 'badge--gray'
}

/** 管理端知识图谱：按教材 / 章节展示知识点掌握度、薄弱点与题目覆盖情况 */
export function KnowledgeGraphPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [graph, setGraph] = useState<KnowledgeGraphDTO | null>(null)
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([])
  const [textbookId, setTextbookId] = useState('')
  const [onlyWeak, setOnlyWeak] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api
      .textbookList()
      .then((list) => setTextbooks(list.filter((t) => !t.deletedAt)))
      .catch(() => undefined)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.knowledgeGraph({
        textbookId: textbookId || undefined,
        onlyWeak
      })
      setGraph(data)
    } catch (err) {
      showToast(errorMessage(err, '加载知识图谱失败'), 'error')
    } finally {
      setLoading(false)
    }
  }, [textbookId, onlyWeak, showToast])

  useEffect(() => {
    void load()
  }, [load])

  const groups = useMemo(() => {
    if (!graph) return []
    const byBook = new Map<string, { title: string; subject: string; chapters: Map<string, KnowledgeNodeDTO[]> }>()
    for (const n of graph.nodes) {
      const book = byBook.get(n.textbookId) ?? { title: n.textbookTitle, subject: n.subject, chapters: new Map<string, KnowledgeNodeDTO[]>() }
      const chKey = n.chapterTitle ?? '未分组'
      const arr = book.chapters.get(chKey) ?? []
      arr.push(n)
      book.chapters.set(chKey, arr)
      byBook.set(n.textbookId, book)
    }
    return [...byBook.entries()].map(([id, b]) => ({
      textbookId: id,
      title: b.title,
      subject: b.subject,
      chapters: [...b.chapters.entries()].map(([title, nodes]) => ({ title, nodes }))
    }))
  }, [graph])

  const relatedNames = useMemo(() => {
    const map = new Map<string, string[]>()
    if (!graph) return map
    const byId = new Map(graph.nodes.map((n) => [n.id, n.name]))
    for (const e of graph.edges) {
      const a = byId.get(e.source)
      const b = byId.get(e.target)
      if (!a || !b) continue
      map.set(e.source, [...(map.get(e.source) ?? []), b])
      map.set(e.target, [...(map.get(e.target) ?? []), a])
    }
    return map
  }, [graph])

  const stats = graph?.stats

  return (
    <div>
      <div className="row row--between">
        <div>
          <h1 className="page-title">知识图谱</h1>
          <p className="page-desc">知识点来自教材解析结果（可在教材详情中查看原文出处）。掌握度随学生每次答题自动更新，薄弱点会优先出现在练习中。</p>
        </div>
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
          刷新
        </button>
      </div>

      <div className="stat-row" style={{ marginTop: 20 }}>
        <div className="stat-card">
          <span className="stat-card__value">{stats?.totalKps ?? 0}</span>
          <span className="stat-card__label">知识点总数</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">{stats?.practiced ?? 0}</span>
          <span className="stat-card__label">已练习</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">{stats?.mastered ?? 0}</span>
          <span className="stat-card__label">已掌握</span>
        </div>
        <div className="stat-card">
          <span className="stat-card__value">{stats?.weak ?? 0}</span>
          <span className="stat-card__label">待加强</span>
        </div>
      </div>

      <div className="card card--tight" style={{ marginTop: 18 }}>
        <div className="row row--wrap">
          <label className="row small">
            <span className="label">教材</span>
            <select className="select" style={{ width: 260 }} value={textbookId} onChange={(e) => setTextbookId(e.target.value)}>
              <option value="">全部教材</option>
              {textbooks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={onlyWeak} onChange={(e) => setOnlyWeak(e.target.checked)} />
            只看待加强知识点
          </label>
          <span className="pill">平均掌握度 {Math.round((stats?.avgMastery ?? 0) * 100)}%（仅统计已练习）</span>
          <span className="faint small">首次使用还没有掌握度数据时，可以先让学生在学习端练一组题。</span>
        </div>
      </div>

      {loading ? (
        <div className="empty" style={{ marginTop: 18 }}>
          <span className="spinner" /> 正在加载知识图谱…
        </div>
      ) : !graph || graph.nodes.length === 0 ? (
        <div className="empty" style={{ marginTop: 18 }}>
          {onlyWeak
            ? '太棒了，当前没有“待加强”的知识点。'
            : '还没有知识点。请先到「教材库」上传并解析教材，系统会自动提取知识点与原文出处。'}
        </div>
      ) : (
        <div className="col" style={{ gap: 18, marginTop: 18 }}>
          {groups.map((book) => (
            <div key={book.textbookId} className="card">
              <div className="section-head">
                <div>
                  <h2 className="section-title">{book.title}</h2>
                  <div className="faint small">
                    {subjectLabel(book.subject)} · {book.chapters.reduce((s, c) => s + c.nodes.length, 0)} 个知识点
                  </div>
                </div>
              </div>
              <div className="col" style={{ gap: 16 }}>
                {book.chapters.map((ch) => (
                  <div key={ch.title}>
                    <div className="kg-chapter-title">{ch.title}</div>
                    <div className="kg-grid">
                      {ch.nodes.map((n) => {
                        const pct = Math.round(n.mastery.mastery * 100)
                        return (
                          <div key={n.id} className={`kg-node kg-node--${n.mastery.level}`}>
                            <div className="row row--between row--top">
                              <div className="grow">
                                <div className="kg-node__name">{n.name}</div>
                                <div className="faint small">
                                  {n.mastery.practiceCount > 0
                                    ? `已练 ${n.mastery.practiceCount} 题 · 答对 ${n.mastery.correctCount} 题 · 正确率 ${Math.round(n.mastery.accuracy * 100)}%`
                                    : '还没有练习记录'}
                                  {n.questionCount > 0 ? ` · 题库 ${n.questionCount} 题` : ' · 暂无题目'}
                                </div>
                              </div>
                              <span className={`badge ${levelBadgeClass(n.mastery.level)}`}>{MASTERY_LEVEL_LABEL[n.mastery.level]}</span>
                            </div>
                            <div className="kg-bar">
                              <div className={`kg-bar__fill kg-bar__fill--${n.mastery.level}`} style={{ width: `${pct}%` }} />
                            </div>
                            <div className="row row--between">
                              <span className="faint small">掌握度 {pct}%</span>
                              <div className="row" style={{ gap: 4 }}>
                                <span className={`badge ${n.origin === 'ai_inferred' ? 'badge--sun' : 'badge--gray'}`}>
                                  {n.origin === 'ai_inferred' ? 'AI 补充 · 待审核' : '教材原文'}
                                </span>
                                {n.ref?.page != null ? <span className="chip">第 {n.ref.page} 页</span> : null}
                              </div>
                            </div>
                            {n.ref?.quote ? <div className="quote">“{n.ref.quote}”</div> : null}
                            {n.description ? <div className="muted small">{n.description}</div> : null}
                            {(relatedNames.get(n.id) ?? []).length > 0 ? (
                              <div className="faint small">同一章节相关知识点：{(relatedNames.get(n.id) ?? []).join('、')}</div>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}