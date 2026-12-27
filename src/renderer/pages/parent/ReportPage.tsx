import { useCallback, useEffect, useState } from 'react'
import type { CoachInsightDTO, ReportAiSummaryDTO, ReportDTO, WeekStatDTO } from '@shared/types'
import { MASTERY_LEVEL_LABEL } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'

function levelBadgeClass(level: string): string {
  if (level === 'mastered') return 'badge--mint'
  if (level === 'learning') return 'badge--lilac'
  if (level === 'weak') return 'badge--coral'
  return 'badge--gray'
}

function shortDate(dateKey: string): string {
  const parts = dateKey.split('-')
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : dateKey
}

function clockOf(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const mm = `${d.getMonth() + 1}/${d.getDate()}`
  return `${mm} ${`${d.getHours()}`.padStart(2, '0')}:${`${d.getMinutes()}`.padStart(2, '0')}`
}

/** 管理端学习报告：近 7/30 天练习统计、错因分布、薄弱知识点、进步榜、家庭建议与可选 AI 总结 */
export function ReportPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [days, setDays] = useState(7)
  const [report, setReport] = useState<ReportDTO | null>(null)
  const [coach, setCoach] = useState<CoachInsightDTO | null>(null)
  const [loading, setLoading] = useState(true)
  const [ai, setAi] = useState<ReportAiSummaryDTO | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setAi(null)
    setAiError(null)
    try {
      const data = await api.reportGet(days)
      setReport(data)
    } catch (err) {
      showToast(errorMessage(err, '加载学习报告失败'), 'error')
    } finally {
      setLoading(false)
    }
    // 追问记录单独取：失败时只是少一张卡，不影响主报告
    try {
      setCoach(await api.coachInsights(days))
    } catch {
      setCoach(null)
    }
  }, [days, showToast])

  useEffect(() => {
    void load()
  }, [load])

  const generateAi = async (): Promise<void> => {
    if (aiLoading) return
    setAiLoading(true)
    setAiError(null)
    try {
      const data = await api.reportAiSummary(days)
      setAi(data)
    } catch (err) {
      const msg = errorMessage(err, 'AI 总结暂时不可用')
      setAiError(msg)
      showToast(msg, 'error')
    } finally {
      setAiLoading(false)
    }
  }

  const ov = report?.overview
  const mode = report?.uiMode ?? 'kid'
  const who = mode === 'kid' ? '学生' : mode === 'teen' ? '学习者' : '你'
  const isAdult = mode === 'adult'
  const maxDaily = Math.max(1, ...(report?.daily.map((d) => d.answered) ?? [1]))
  const maxCause = Math.max(1, ...(report?.errorCauses.map((c) => c.count) ?? [1]))
  const maxCoachAsk = Math.max(1, ...(coach?.byKp.map((k) => k.asks) ?? [1]))

  return (
    <div className="report-page">
      <div className="row row--between row--wrap">
        <div>
          <h1 className="page-title">学习报告</h1>
          <p className="page-desc">
            {isAdult
              ? '只看你自己的数据，不和别人比较。报告全部在本地统计生成，离线也能查看。'
              : mode === 'teen'
                ? '只看这位学习者自己的数据，不做排名比较。报告全部在本地统计生成，离线也能查看。'
                : '只用学生自己的数据看进步，不做排名比较。报告全部在本地统计生成，离线也能查看。'}
          </p>
        </div>
        <div className="row row--wrap">
          <button type="button" className={`filter-chip ${days === 7 ? 'filter-chip--active' : ''}`} onClick={() => setDays(7)}>
            近 7 天
          </button>
          <button type="button" className={`filter-chip ${days === 30 ? 'filter-chip--active' : ''}`} onClick={() => setDays(30)}>
            近 30 天
          </button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            刷新
          </button>
        </div>
      </div>

      {loading || !report || !ov ? (
        <div className="empty" style={{ marginTop: 24 }}>
          <span className="spinner" /> 正在生成报告…
        </div>
      ) : (
        <>
          <div className="stat-row" style={{ marginTop: 20 }}>
            <div className="stat-card">
              <span className="stat-card__value">{ov.answeredCount}</span>
              <span className="stat-card__label">答题数（答对 {ov.correctCount} 题）</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{Math.round(ov.accuracy * 100)}%</span>
              <span className="stat-card__label">正确率</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{ov.practiceMinutes}</span>
              <span className="stat-card__label">练习时长（分钟）</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{ov.activeDays}</span>
              <span className="stat-card__label">活跃天数</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{ov.mistakesNew}</span>
              <span className="stat-card__label">新增错题（已掌握 {ov.mistakesMastered}）</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">{ov.reviewsCompleted}</span>
              <span className="stat-card__label">完成复习任务（次）</span>
            </div>
            <div className="stat-card">
              <span className="stat-card__value">
                {ov.masteredKps}/{ov.totalKps}
              </span>
              <span className="stat-card__label">已掌握知识点（待加强 {ov.weakKps}）</span>
            </div>
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <div className="section-head">
              <h2 className="section-title">每日练习</h2>
              <span className="faint small">柱高表示当天答题数，数字为答对题数</span>
            </div>
            <div className="report-chart">
              {report.daily.map((d, i) => {
                const height = d.answered === 0 ? 4 : Math.max(8, Math.round((d.answered / maxDaily) * 100))
                const showLabel = days <= 14 || i % 5 === 0 || i === report.daily.length - 1
                return (
                  <div key={d.date} className="report-bar-col" title={`${d.date}：答题 ${d.answered} 道，答对 ${d.correct} 道`}>
                    <div className="report-bar-area">
                      <div
                        className={`report-bar ${d.answered === 0 ? 'report-bar--empty' : d.accuracy >= 0.8 ? 'report-bar--good' : 'report-bar--normal'}`}
                        style={{ height: `${height}%` }}
                      >
                        {d.answered > 0 ? <span className="report-bar-num">{d.answered}</span> : null}
                      </div>
                    </div>
                    <span className="report-bar-label">{showLabel ? shortDate(d.date) : ''}</span>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <div className="section-head">
              <h2 className="section-title">每周对比（近 8 周）</h2>
              <span className="faint small">柱：当周答题数 · 线：当周正确率（%）；按周一为界归周</span>
            </div>
            <div className="week-note">{report.weekNote}</div>
            <WeeklyChart weeks={report.weeks} />
            <div className="week-table">
              <div className="week-table__head">
                <span>周</span>
                <span>答题</span>
                <span>正确率</span>
                <span>活跃天</span>
                <span>时长</span>
                <span>新增错题</span>
              </div>
              {report.weeks.map((w) => (
                <div key={w.weekStart} className={`week-table__row ${w.label === '本周' ? 'week-table__row--now' : ''}`}>
                  <span className="week-table__label">{w.label}</span>
                  <span>
                    {w.answered}
                    {w.answeredDelta !== null && w.answered > 0 ? (
                      <em className={w.answeredDelta >= 0 ? 'delta-up' : 'delta-down'}>
                        {w.answeredDelta >= 0 ? ` +${w.answeredDelta}` : ` ${w.answeredDelta}`}
                      </em>
                    ) : null}
                  </span>
                  <span>
                    {w.answered === 0 ? '—' : `${Math.round(w.accuracy * 100)}%`}
                    {w.accuracyDelta !== null && w.answered > 0 ? (
                      <em className={w.accuracyDelta >= 0 ? 'delta-up' : 'delta-down'}>
                        {w.accuracyDelta >= 0
                          ? ` +${Math.round(w.accuracyDelta * 100)}pt`
                          : ` ${Math.round(w.accuracyDelta * 100)}pt`}
                      </em>
                    ) : null}
                  </span>
                  <span>{w.activeDays} 天</span>
                  <span>{w.minutes} 分</span>
                  <span>{w.mistakesNew}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="report-grid" style={{ marginTop: 18 }}>
            <div className="card">
              <div className="section-head">
                <h2 className="section-title">错因分布</h2>
                <span className="faint small">来自学生答题记录与自主选择的错因</span>
              </div>
              {report.errorCauses.length === 0 ? (
                <p className="muted small">本周期还没有记录到错因。学生答错后可以选择错因，我们也会自动给出初步判断。</p>
              ) : (
                <div className="col" style={{ gap: 10 }}>
                  {report.errorCauses.map((c) => (
                    <div key={c.code ?? 'none'} className="report-row">
                      <span className="report-row__name">{c.name}</span>
                      <div className="report-bar-track">
                        <div className="report-bar-fill report-bar-fill--coral" style={{ width: `${Math.round((c.count / maxCause) * 100)}%` }} />
                      </div>
                      <span className="report-row__value">{c.count} 次</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <div className="section-head">
                <h2 className="section-title">学科表现</h2>
                <span className="faint small">按练习所属学科统计</span>
              </div>
              {report.subjects.length === 0 ? (
                <p className="muted small">本周期还没有答题记录。</p>
              ) : (
                <div className="col" style={{ gap: 10 }}>
                  {report.subjects.map((s) => (
                    <div key={s.subject} className="report-row">
                      <span className="report-row__name">{s.label}</span>
                      <div className="report-bar-track">
                        <div className="report-bar-fill" style={{ width: `${Math.round(s.accuracy * 100)}%` }} />
                      </div>
                      <span className="report-row__value">
                        {Math.round(s.accuracy * 100)}%（{s.answered} 题）
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="card coach-insight" style={{ marginTop: 18 }}>
            <div className="section-head">
              <h2 className="section-title">思考卡点（答题时的追问）</h2>
              <span className="faint small">来自答题页「问问教练」的真实问答，只保存在本机</span>
            </div>
            {!coach || coach.totals.asks === 0 ? (
              <p className="muted small">
                本周期还没有追问记录。
                {isAdult
                  ? '做练习时点右上角「追问」，可以针对当前这道题问思路；'
                  : `${who}做题时点右上角「问问教练」，可以针对当前题目问思路；`}
                教练只给提示、不直接给答案，所以这里的记录能看出真正卡在哪一步，比只看错题更有信息量。
              </p>
            ) : (
              <>
                <div className="row row--wrap coach-insight__stats">
                  <span className="chip">追问 {coach.totals.asks} 次</span>
                  {coach.totals.questions > 0 ? <span className="chip">涉及 {coach.totals.questions} 道题</span> : null}
                  <span className={`chip ${coach.totals.answerDemands > 0 ? 'chip--warn' : ''}`}>
                    直接要答案 {coach.totals.answerDemands} 次
                  </span>
                  {coach.totals.deepAsks > 0 ? <span className="chip">问到第 2 级以上 {coach.totals.deepAsks} 次</span> : null}
                  {coach.totals.offline > 0 ? <span className="chip">离线引导 {coach.totals.offline} 次</span> : null}
                </div>
                <div className="report-grid" style={{ marginTop: 14 }}>
                  <div>
                    <div className="section-head">
                      <h3 className="section-title section-title--sm">卡得最多的知识点</h3>
                    </div>
                    <div className="col" style={{ gap: 10 }}>
                      {coach.byKp.map((k) => (
                        <div key={k.kpId} className="report-row">
                          <span className="report-row__name" title={k.textbookTitle ?? k.name}>
                            {k.name}
                          </span>
                          <div className="report-bar-track">
                            <div
                              className="report-bar-fill report-bar-fill--coral"
                              style={{ width: `${Math.round((k.asks / maxCoachAsk) * 100)}%` }}
                            />
                          </div>
                          <span className="report-row__value">{k.asks} 次</span>
                        </div>
                      ))}
                      {coach.byKp.length === 0 ? (
                        <p className="muted small">这些追问还没有关联到具体知识点，换个知识点重做时会自动归位。</p>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="section-head">
                      <h3 className="section-title section-title--sm">最近问了什么</h3>
                      <span className="faint small">追问次数与索要答案的倾向，能反映真正的卡点</span>
                    </div>
                    <div className="coach-log">
                      {coach.recent.map((item) => (
                        <div key={item.id} className="coach-log__item">
                          <div className="coach-log__meta">
                            <span>{clockOf(item.at)}</span>
                            {item.kpName ? <span className="chip chip--tiny">{item.kpName}</span> : null}
                            {item.demandAnswer ? <span className="badge badge--sun">直接要答案</span> : null}
                            {item.offline ? <span className="badge badge--gray">离线引导</span> : null}
                          </div>
                          {item.questionStem ? <div className="coach-log__stem">题目：{item.questionStem}</div> : null}
                          <div className="coach-log__ask">
                            {isAdult ? '你' : who}问：{item.message}
                          </div>
                          <div className="coach-log__reply">教练答：{item.reply}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <ol className="report-tips" style={{ marginTop: 14 }}>
                  {coach.tips.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ol>
              </>
            )}
          </div>

          <div className="report-grid" style={{ marginTop: 18 }}>
            <div className="card">
              <div className="section-head">
                <h2 className="section-title">需要关注的知识点</h2>
                <span className="faint small">掌握度较低或正确率不高的知识点（最多 5 个）</span>
              </div>
              {report.weakKps.length === 0 ? (
                <p className="muted small">目前没有明显薄弱的知识点，继续保持！</p>
              ) : (
                <div className="col" style={{ gap: 12 }}>
                  {report.weakKps.map((k) => (
                    <div key={k.kpId} className="report-weak">
                      <div className="row row--between row--wrap">
                        <b>{k.name}</b>
                        <div className="row row--wrap">
                          <span className={`badge ${levelBadgeClass(k.level)}`}>
                            {MASTERY_LEVEL_LABEL[k.level]} {Math.round(k.mastery * 100)}%
                          </span>
                          <span className="chip">答对率 {Math.round(k.accuracy * 100)}%</span>
                          <span className="chip">已练 {k.practiceCount} 题</span>
                        </div>
                      </div>
                      <div className="faint small">
                        {k.textbookTitle}
                        {k.chapterTitle ? ` · ${k.chapterTitle}` : ''}
                      </div>
                      {k.errorTop.length > 0 ? (
                        <div className="row row--wrap">
                          {k.errorTop.map((e) => (
                            <span key={e.code} className="badge badge--sun">
                              {e.name} × {e.count}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <div className="report-suggestion">建议：{k.suggestion}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="col" style={{ gap: 18 }}>
              <div className="card">
                <div className="section-head">
                  <h2 className="section-title">进步榜</h2>
                  <span className="faint small">区间内掌握度提升明显的知识点</span>
                </div>
                {report.improvements.length === 0 ? (
                  <p className="muted small">暂时还没有明显提升的知识点，完成练习后这里会记录学生的进步。</p>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {report.improvements.map((i) => (
                      <div key={i.kpId} className="report-imp">
                        <b>{i.name}</b>
                        <span className="muted">
                          {Math.round(i.masteryBefore * 100)}% → {Math.round(i.masteryNow * 100)}%
                        </span>
                        <span className="badge badge--mint">+{Math.round(i.delta * 100)}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="section-head">
                  {/* 成人自学时“家庭建议”不成立 */}
                  <h2 className="section-title">{isAdult ? '学习建议' : '家庭建议'}</h2>
                  <span className="faint small">根据本地统计数据自动生成</span>
                </div>
                <ol className="report-tips">
                  {report.suggestions.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              </div>
            </div>
          </div>

          <div className="card report-ai" style={{ marginTop: 18 }}>
            <div className="row row--between row--wrap">
              <div>
                <h2 className="section-title">AI 阶段反馈（可选）</h2>
                <p className="muted small" style={{ marginTop: 4 }}>
                  只把上面的统计数字（不含真实姓名等身份信息）发给已配置的模型生成一段反馈，仅供管理员参考；不配置模型也能看完整报告。
                </p>
              </div>
              <button type="button" className="btn btn--primary" onClick={() => void generateAi()} disabled={aiLoading}>
                {aiLoading ? '正在生成…' : ai ? '重新生成 AI 反馈' : '生成 AI 反馈'}
              </button>
            </div>
            {aiError ? <div className="alert alert--warn" style={{ marginTop: 12 }}>{aiError}</div> : null}
            {ai ? (
              <div className="report-ai__body">
                <p>{ai.text}</p>
                <div className="faint small">
                  由 {ai.modelUsed ?? '模型'} 生成 · {ai.generatedAt.slice(0, 16).replace('T', ' ')} · AI 生成内容仅供参考，请结合学生实际情况判断
                </div>
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}
/** 近 8 周的柱+折线：柱是当周答题量，线是当周正确率，一眼看出「量」和「准」是否都在往好的方向走 */
function WeeklyChart({ weeks }: { weeks: WeekStatDTO[] }): React.ReactElement {
  if (weeks.length === 0 || weeks.every((w) => w.answered === 0)) {
    return <p className="muted small" style={{ marginTop: 8 }}>近 8 周还没有练习数据，练几题后这里就会出现趋势。</p>
  }
  const W = 680
  const H = 210
  const padX = 46
  const padTop = 18
  const padBottom = 30
  const innerW = W - padX * 2
  const innerH = H - padTop - padBottom
  const maxAnswered = Math.max(1, ...weeks.map((w) => w.answered))
  const step = innerW / weeks.length
  const barW = Math.min(26, step * 0.4)

  const xOf = (i: number): number => padX + step * i + step / 2
  const yOfAnswered = (n: number): number => padTop + innerH - (n / maxAnswered) * innerH
  const yOfAccuracy = (a: number): number => padTop + innerH - Math.max(0, Math.min(1, a)) * innerH

  const linePoints = weeks
    .map((w, i) => (w.answered > 0 ? `${xOf(i)},${yOfAccuracy(w.accuracy)}` : null))
    .filter(Boolean)
    .join(' ')

  return (
    <div className="week-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="近 8 周答题量与正确率趋势">
        {[0, 0.5, 1].map((ratio) => (
          <line
            key={ratio}
            x1={padX}
            x2={W - padX}
            y1={padTop + innerH * (1 - ratio)}
            y2={padTop + innerH * (1 - ratio)}
            className="week-chart__grid"
          />
        ))}
        {[0, 0.5, 1].map((ratio) => (
          <text key={`t${ratio}`} x={padX - 8} y={padTop + innerH * (1 - ratio) + 4} textAnchor="end" className="week-chart__axis">
            {Math.round(ratio * 100)}%
          </text>
        ))}
        {weeks.map((w, i) => {
          const h = w.answered === 0 ? 0 : Math.max(3, innerH - (yOfAnswered(w.answered) - padTop))
          return (
            <g key={w.weekStart}>
              <rect
                x={xOf(i) - barW / 2}
                y={padTop + innerH - h}
                width={barW}
                height={h}
                rx={6}
                className={`week-chart__bar ${w.label === '本周' ? 'week-chart__bar--now' : ''}`}
              >
                <title>{`${w.label}（${w.weekStart} 起）：答题 ${w.answered} 道，正确率 ${Math.round(w.accuracy * 100)}%`}</title>
              </rect>
              {w.answered > 0 ? (
                <text x={xOf(i)} y={padTop + innerH - h - 4} textAnchor="middle" className="week-chart__num">
                  {w.answered}
                </text>
              ) : null}
              <text x={xOf(i)} y={H - 10} textAnchor="middle" className="week-chart__axis">
                {w.label}
              </text>
            </g>
          )
        })}
        {linePoints ? <polyline points={linePoints} className="week-chart__line" fill="none" /> : null}
        {weeks.map((w, i) =>
          w.answered > 0 ? <circle key={`d${w.weekStart}`} cx={xOf(i)} cy={yOfAccuracy(w.accuracy)} r={3.5} className="week-chart__dot" /> : null
        )}
      </svg>
    </div>
  )
}