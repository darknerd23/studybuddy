import { useCallback, useEffect, useState } from 'react'
import type { MasteryLevel } from '@shared/enums'
import type { WeaknessItemDTO, WeaknessReportDTO } from '@shared/types'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'

const WINDOWS: { days: 7 | 30 | 90; label: string; hint: string }[] = [
  { days: 7, label: '近 7 天', hint: '看最近一周的即时掌握情况' },
  { days: 30, label: '近 30 天', hint: '看一个月的稳定薄弱点' },
  { days: 90, label: '近 90 天', hint: '看长期积累的知识漏洞' }
]

const LEVEL_LABEL: Record<MasteryLevel, string> = {
  not_started: '未开始',
  weak: '薄弱',
  learning: '学习中',
  mastered: '已掌握'
}

function trendText(item: WeaknessItemDTO): { text: string; cls: string } {
  const delta = item.trend.delta
  const abs = Math.abs(Math.round(delta * 100))
  if (delta > 0.05) return { text: `较上一周期提升 ${abs}%`, cls: 'weak-trend weak-trend--up' }
  if (delta < -0.05) return { text: `较上一周期下降 ${abs}%`, cls: 'weak-trend weak-trend--down' }
  return { text: '与上一周期持平', cls: 'weak-trend' }
}

/** 薄弱点看板：7 / 30 / 90 天窗口的可解释薄弱排行 + 专项练习准备 */
export function WeaknessPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [days, setDays] = useState<7 | 30 | 90>(7)
  const [report, setReport] = useState<WeaknessReportDTO | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const load = useCallback(
    async (win: 7 | 30 | 90) => {
      setLoading(true)
      try {
        const res = await api.weaknessGet(win)
        setReport(res)
        setSelected(new Set(res.ranking.slice(0, 3).map((r) => r.kpId)))
      } catch (err) {
        showToast(errorMessage(err, '加载薄弱点分析失败'), 'error')
      } finally {
        setLoading(false)
      }
    },
    [showToast]
  )

  useEffect(() => {
    void load(days)
  }, [days, load])

  const toggle = (kpId: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(kpId)) next.delete(kpId)
      else if (next.size < 6) next.add(kpId)
      else showToast('一次最多选择 6 个知识点', 'info')
      return next
    })
  }

  const prepareReview = async (): Promise<void> => {
    if (!report || busy || selected.size === 0) return
    setBusy(true)
    try {
      const res = await api.weaknessReview({ kpIds: [...selected], count: 6 })
      showToast(
        `已为学生准备好 ${res.questionCount} 道「${res.kpNames.join('」「')}」专项练习，学生打开「开始学习」即可继续`,
        'success'
      )
    } catch (err) {
      showToast(errorMessage(err, '准备专项练习失败，请重试'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const activeWindow = WINDOWS.find((w) => w.days === days) ?? WINDOWS[0]

  return (
    <div className="report-page weak-page">
      <div className="row row--between row--wrap">
        <div>
          <h1 className="page-title">薄弱点看板</h1>
          <p className="page-desc">
            综合近 7 / 30 / 90 天的练习正确率、错题数量、作业错题、掌握度与变化趋势，找出最值得先补的知识点。只和学生自己比，不做任何排名。
          </p>
        </div>
        <div className="row row--wrap">
          {WINDOWS.map((w) => (
            <button
              key={w.days}
              type="button"
              className={`filter-chip ${days === w.days ? 'filter-chip--active' : ''}`}
              onClick={() => setDays(w.days)}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {loading || !report ? (
        <div className="empty" style={{ marginTop: 24 }}>
          <span className="spinner" /> 正在分析薄弱知识点…
        </div>
      ) : (
        <>
          <p className="muted small" style={{ margin: '12px 0 0' }}>
            {activeWindow.hint} · 数据截止 {report.dataCutoffAt.slice(0, 16).replace('T', ' ')}
          </p>

          <div className="stat-row" style={{ marginTop: 16 }}>
            <div className="stat-card">
              <span className="stat-card__value">{report.overview.weakKps}</span>
              <span className="stat-card__label">需重点关注的知识点</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{report.overview.totalWrong}</span>
              <span className="stat-card__label">窗口内错题次数（练习 + 作业）</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{report.overview.answeredCount}</span>
              <span className="stat-card__label">窗口内答题数</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{Math.round(report.overview.accuracy * 100)}%</span>
              <span className="stat-card__label">窗口内正确率</span>
            </div>
          </div>

          <div className="card weak-plan">
            <div className="row row--between row--wrap">
              <div>
                <h3 className="section-title" style={{ marginBottom: 6 }}>
                  📋 这周的小计划
                </h3>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span className="badge badge--lilac">建议每天 {report.plan.dailyMinutes} 分钟</span>
                  {report.plan.focusKpNames.length > 0 ? (
                    report.plan.focusKpNames.map((name) => (
                      <span key={name} className="badge badge--sun">
                        重点：{name}
                      </span>
                    ))
                  ) : (
                    <span className="badge">暂未锁定重点知识点</span>
                  )}
                </div>
              </div>
              <div className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void prepareReview()}
                  disabled={busy || selected.size === 0}
                >
                  {busy ? <span className="spinner spinner--light" /> : '▶'}{' '}
                  {selected.size > 0 ? `为学生准备专项练习（${selected.size}）` : '请先勾选知识点'}
                </button>
                <span className="muted small">将在学生端生成一组新练习，会替换当前未完成的练习</span>
              </div>
            </div>
            <ol className="weak-plan__steps">
              {report.plan.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>

          {report.ranking.length === 0 ? (
            <div className="card weak-empty">
              <div className="weak-empty__icon">🌱</div>
              <h3>暂时没有薄弱点，继续保持</h3>
              <p className="muted">
                最近 {report.windowDays} 天还没有足够的练习或已确认的作业错题。可以让学生先完成一次练习，或上传作业照片并由管理员确认错题后再来看。
              </p>
            </div>
          ) : (
            <div className="weak-list">
              {report.ranking.map((item, idx) => {
                const trend = trendText(item)
                const checked = selected.has(item.kpId)
                return (
                  <div key={item.kpId} className={`card weak-card${checked ? ' weak-card--checked' : ''}`}>
                    <div className="weak-card__head">
                      <label className="weak-card__check">
                        <input type="checkbox" checked={checked} onChange={() => toggle(item.kpId)} />
                        <span className="weak-rank">{idx + 1}</span>
                      </label>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <strong className="weak-name">{item.name}</strong>
                          <span className="badge badge--gray">
                            {item.masteryLevel === 'not_started' ? '未开始' : LEVEL_LABEL[item.masteryLevel]}
                          </span>
                          {item.topCause ? (
                            <span className="badge badge--coral">主要错因：{item.topCause.name}</span>
                          ) : null}
                          <span className="badge">作业错题 {item.homeworkWrongCount}</span>
                        </div>
                        <div className="muted small" style={{ marginTop: 4 }}>
                          {item.textbookTitle}
                          {item.chapterTitle ? ` · ${item.chapterTitle}` : ''}
                        </div>
                      </div>
                      <div className="weak-score">
                        <span className="weak-score__value">{item.score}</span>
                        <span className="weak-score__label">薄弱指数</span>
                      </div>
                    </div>

                    <div className="weak-metrics">
                      <div className="weak-metric">
                        <div className="row row--between">
                          <span className="muted small">掌握度</span>
                          <strong>{Math.round(item.mastery * 100)}%</strong>
                        </div>
                        <div className="report-bar-track">
                          <div
                            className={`report-bar-fill${item.mastery >= 0.55 ? '' : ' report-bar-fill--coral'}`}
                            style={{ width: `${Math.round(item.mastery * 100)}%` }}
                          />
                        </div>
                      </div>
                      <div className="weak-metric">
                        <div className="row row--between">
                          <span className="muted small">窗口内正确率</span>
                          <strong>{item.totalCount > 0 ? `${Math.round(item.accuracy * 100)}%（${item.totalCount} 题）` : '暂无练习'}</strong>
                        </div>
                        <div className="report-bar-track">
                          <div
                            className={`report-bar-fill${item.accuracy >= 0.7 ? '' : ' report-bar-fill--coral'}`}
                            style={{ width: `${Math.round(item.accuracy * 100)}%` }}
                          />
                        </div>
                      </div>
                      <div className="weak-metric weak-metric--plain">
                        <span className="muted small">窗口内错题</span>
                        <strong>
                          {item.wrongCount} 次{item.homeworkWrongCount > 0 ? `（作业 ${item.homeworkWrongCount}）` : ''}
                        </strong>
                        <span className={trend.cls}>{trend.text}</span>
                      </div>
                    </div>

                    {item.errorTop.length > 0 ? (
                      <div className="weak-causes">
                        <span className="muted small">错因分布：</span>
                        {item.errorTop.map((c) => (
                          <span key={c.code} className="pill">
                            {c.name} × {c.count}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="report-suggestion weak-suggestion">💡 {item.suggestion}</div>
                  </div>
                )
              })}
            </div>
          )}

          <p className="muted small" style={{ marginTop: 16 }}>
            薄弱指数由错题次数、作业错题、掌握度、正确率与趋势综合计算，仅用于决定先补哪一块，不代表任何排名。统计时间：
            {report.generatedAt.slice(0, 19).replace('T', ' ')}（快照已保存在本机）。
          </p>
        </>
      )}
    </div>
  )
}