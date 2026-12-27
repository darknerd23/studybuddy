import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { MistakeDTO, MistakeGroupDTO } from '@shared/types'
import type { CauseCode } from '@shared/enums'
import { CAUSE_LABEL, CAUSE_TAGS, MISTAKE_MASTERY_LABEL, MISTAKE_SOURCE_LABEL } from '@shared/enums'
import { api, errorMessage } from '../api/client'
import { Mascot } from '../components/Mascot'
import { QButton } from '../components/QButton'
import { useAppStore } from '../stores/useAppStore'

const MASTERY_FILTERS: { key: 'all' | 'unmastered' | 'needs_review' | 'mastered'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'unmastered', label: '待复习' },
  { key: 'needs_review', label: '巩固中' },
  { key: 'mastered', label: '已掌握' }
]

/**
 * 学生错题本：默认按「知识点」聚类——同一知识点下错的题放在一起，一眼看出哪类题老出错，
 * 点一下就能把这一类题一起去复习；也可以切换成按题目逐条看。
 */
export function MistakesPage(): React.ReactElement {
  const navigate = useNavigate()
  const showToast = useAppStore((s) => s.showToast)
  const [view, setView] = useState<'group' | 'item'>('group')
  const [groups, setGroups] = useState<MistakeGroupDTO[]>([])
  const [list, setList] = useState<MistakeDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [mastery, setMastery] = useState<'all' | 'unmastered' | 'needs_review' | 'mastered'>('all')
  const [cause, setCause] = useState<'all' | CauseCode>('all')
  const [kpFilter, setKpFilter] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)

  const filter = useMemo(
    () => ({
      masteryStatus: mastery === 'all' ? undefined : mastery,
      causeCode: cause === 'all' ? undefined : cause
    }),
    [mastery, cause]
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [groupRows, itemRows] = await Promise.all([
        api.mistakeGroups({ ...filter, limit: 200 }),
        api.mistakeList({ ...filter, kpId: kpFilter ?? undefined, limit: 200 })
      ])
      setGroups(groupRows)
      setList(itemRows)
    } catch (err) {
      showToast(errorMessage(err, '加载错题本失败'), 'error')
    } finally {
      setLoading(false)
    }
  }, [filter, kpFilter, showToast])

  useEffect(() => {
    void load()
  }, [load])

  const startReview = async (params: { kpId?: string | null; count?: number; key: string }): Promise<void> => {
    if (starting) return
    setStarting(params.key)
    try {
      await api.practiceStart({
        mode: 'mistake',
        count: params.count ?? 5,
        mistakeKpIds: params.kpId ? [params.kpId] : undefined
      })
      navigate('/practice')
    } catch (err) {
      showToast(errorMessage(err, '现在没有需要复习的错题'), 'error')
    } finally {
      setStarting(null)
    }
  }

  const pending = list.filter((m) => m.masteryStatus === 'unmastered').length
  const totalMistakes = groups.reduce((s, g) => s + g.total, 0)
  const filtered = mastery !== 'all' || cause !== 'all' || kpFilter !== null

  return (
    <div className="mistakes-screen">
      <header className="practice-top">
        <button type="button" className="practice-back" onClick={() => navigate('/')}>
          ← 返回首页
        </button>
        <div className="row">
          <span className="pill">我的错题本</span>
          <span className="pill pill--ok">
            共 {totalMistakes} 道 · {groups.length} 个知识点
          </span>
        </div>
        <span className="pill pill--warn">错题会自动合并，不会越堆越多</span>
      </header>

      <main className="mistakes-main">
        <div className="mistakes-head">
          <div>
            <h1 className="child-title" style={{ fontSize: 36, textAlign: 'left' }}>
              错题本
            </h1>
            <p className="muted" style={{ marginTop: 4 }}>
              先把同一知识点的错题放在一起看：一类题一起补，比一道一道刷更容易开窍。
            </p>
          </div>
          <div className="row row--wrap" style={{ gap: 8 }}>
            <button
              type="button"
              className={`filter-chip ${view === 'group' ? 'filter-chip--active' : ''}`}
              onClick={() => setView('group')}
            >
              按知识点
            </button>
            <button
              type="button"
              className={`filter-chip ${view === 'item' ? 'filter-chip--active' : ''}`}
              onClick={() => setView('item')}
            >
              按题目
            </button>
            <QButton
              variant="mint"
              size="lg"
              onClick={() => void startReview({ key: 'all', count: 5 })}
              disabled={starting !== null || totalMistakes === 0}
            >
              {starting === 'all' ? '正在准备…' : '复习错题'}
            </QButton>
          </div>
        </div>

        <div className="mistake-filters">
          <div className="row row--wrap">
            {MASTERY_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`filter-chip ${mastery === f.key ? 'filter-chip--active' : ''}`}
                onClick={() => setMastery(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="row row--wrap">
            <button type="button" className={`filter-chip ${cause === 'all' ? 'filter-chip--active' : ''}`} onClick={() => setCause('all')}>
              全部错因
            </button>
            {CAUSE_TAGS.map((c) => (
              <button
                key={c.code}
                type="button"
                className={`filter-chip ${cause === c.code ? 'filter-chip--active' : ''}`}
                onClick={() => setCause(c.code)}
              >
                {c.name}
              </button>
            ))}
          </div>
          {kpFilter ? (
            <div className="row row--wrap">
              <span className="badge badge--lilac">
                只看知识点：{groups.find((g) => g.kpId === kpFilter)?.kpName ?? '已选知识点'}
              </span>
              <button type="button" className="btn btn--sm" onClick={() => setKpFilter(null)}>
                取消只看这一知识点
              </button>
            </div>
          ) : null}
        </div>

        {loading ? (
          <div className="empty">
            <span className="spinner" /> 正在加载错题本…
          </div>
        ) : totalMistakes === 0 ? (
          <div className="empty mistakes-empty">
            <Mascot />
            <p style={{ fontSize: 20, fontWeight: 800, color: 'var(--c-ink)' }}>
              {filtered ? '这个筛选条件下暂时没有错题哦' : '太棒了，现在没有错题！'}
            </p>
            <p>做题时不小心错的题会自动收进这里，弄懂它们就能变成你的拿手题。</p>
            <QButton variant="ghost" size="md" onClick={() => navigate('/practice')}>
              去练一练
            </QButton>
          </div>
        ) : view === 'group' ? (
          <div className="mistake-groups">
            {groups.map((g) => {
              const key = g.kpId ?? 'none'
              const busy = starting === key
              const reviewCount = Math.min(10, Math.max(3, g.unmastered + g.needsReview + 1))
              return (
                <article key={key} className="mistake-group">
                  <div className="row row--between row--wrap">
                    <div className="row row--wrap">
                      <span className="badge badge--lilac">{g.kpName}</span>
                      {g.unmastered > 0 ? <span className="badge badge--coral">待复习 {g.unmastered}</span> : null}
                      {g.needsReview > 0 ? <span className="badge badge--sun">巩固中 {g.needsReview}</span> : null}
                      {g.mastered > 0 ? <span className="badge badge--mint">已掌握 {g.mastered}</span> : null}
                    </div>
                    <span className="faint small">
                      共 {g.total} 道 · 累计错 {g.occurrenceTotal} 次 · 最近 {g.lastSeenAt.slice(5, 10)}
                    </span>
                  </div>

                  <div className="mistake-group__stem">{g.sampleStem}</div>

                  <div className="row row--between row--wrap mistake-group__foot">
                    <span className="faint small">
                      {g.textbookTitle ? `${g.textbookTitle}${g.chapterTitle ? ' · ' + g.chapterTitle : ''}` : '未关联教材'}
                      {g.topCauses.length > 0
                        ? ` · 主要错因：${g.topCauses.map((c) => `${CAUSE_LABEL[c.code]}×${c.count}`).join('、')}`
                        : ''}
                    </span>
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => {
                          setView('item')
                          setKpFilter(g.kpId)
                        }}
                      >
                        看这一类的错题
                      </button>
                      <QButton
                        variant="mint"
                        size="sm"
                        disabled={starting !== null}
                        onClick={() =>
                          void startReview({
                            key,
                            kpId: g.kpId,
                            count: reviewCount
                          })
                        }
                      >
                        {busy ? '正在准备…' : `复习这一类（${reviewCount} 题）`}
                      </QButton>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="mistake-list">
            {list.map((m) => {
              const open = expanded === m.id
              return (
                <article key={m.id} className={`mistake-card ${m.masteryStatus === 'mastered' ? 'mistake-card--mastered' : ''}`}>
                  <div className="row row--between row--wrap">
                    <div className="row row--wrap">
                      <span className="badge badge--lilac">{m.kpName ?? '未分类知识点'}</span>
                      <span
                        className={`badge ${
                          m.masteryStatus === 'mastered' ? 'badge--mint' : m.masteryStatus === 'needs_review' ? 'badge--sun' : 'badge--coral'
                        }`}
                      >
                        {MISTAKE_MASTERY_LABEL[m.masteryStatus]}
                      </span>
                      {m.causeCode ? <span className="badge badge--gray">错因：{CAUSE_LABEL[m.causeCode]}</span> : null}
                      <span className="chip">{MISTAKE_SOURCE_LABEL[m.source] ?? m.source}</span>
                    </div>
                    <span className="faint small">错过 {m.occurrenceCount} 次 · 最近 {m.lastSeenAt.slice(5, 10)}</span>
                  </div>
                  <div className="mistake-stem">{m.stem}</div>
                  {m.options && m.options.length > 0 ? (
                    <div className="mistake-options">
                      {m.options.map((opt, i) => {
                        const isCorrect = opt === m.correctAnswer
                        return (
                          <div key={i} className={`mistake-opt ${isCorrect ? 'mistake-opt--correct' : ''}`}>
                            <span className="font-bold">{String.fromCharCode(65 + i)}.</span> {opt}
                            {isCorrect ? <span className="badge badge--mint" style={{ marginLeft: 6 }}>正确答案</span> : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                  <div className="mistake-answers">
                    <span>
                      <b>我的答案：</b>
                      <em className="feedback-wrong">{m.studentAnswer?.trim() ? m.studentAnswer : '（没有作答）'}</em>
                    </span>
                    <span>
                      <b>正确答案：</b>
                      <em className="answer-ok">{m.correctAnswer ?? '—'}</em>
                    </span>
                  </div>
                  <div className="row row--between">
                    <span className="faint small">
                      {m.textbookTitle ? `${m.textbookTitle}${m.chapterTitle ? ' · ' + m.chapterTitle : ''}` : ''}
                    </span>
                    <button type="button" className="btn btn--sm" onClick={() => setExpanded(open ? null : m.id)}>
                      {open ? '收起解析' : '看解析'}
                    </button>
                  </div>
                  {open ? (
                    <div className="mistake-analysis">
                      {m.analysis ? m.analysis : '这道题暂时没有文字解析，复习时可以对照课本原文再想一想。'}
                      {m.causeCodes && m.causeCodes.length > 0 ? (
                        <div className="faint small" style={{ marginTop: 6 }}>
                          出现过的错因：{m.causeCodes.map((c) => CAUSE_LABEL[c]).join('、')}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              )
            })}
            {list.length === 0 ? <div className="empty">这个知识点下暂时没有错题了</div> : null}
          </div>
        )}
      </main>
    </div>
  )
}
