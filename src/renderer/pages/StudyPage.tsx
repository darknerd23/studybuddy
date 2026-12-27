import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LessonDTO, LessonDueCardDTO, StudyOverviewDTO } from '@shared/types'
import { EDU_STAGE_LABEL, EDU_STAGES, MASTERY_LEVEL_LABEL, gradeLabelOf, subjectLabel, type EduStage } from '@shared/enums'
import { api, errorMessage } from '../api/client'
import { useAppStore } from '../stores/useAppStore'
import { useUiMode } from '../stores/useUiMode'

type Mode = 'browse' | 'lesson' | 'cards'

const STUDY_STAGE_KEY = 'studybuddy.study.stage'

function pickDefaultStage(data: StudyOverviewDTO): string {
  if (data.items.length === 0) return ''
  let saved = ''
  try {
    saved = window.localStorage.getItem(STUDY_STAGE_KEY) ?? ''
  } catch {
    saved = ''
  }
  const stages = [...new Set(data.items.map((i) => i.stage))]
  if (saved && stages.includes(saved)) return saved
  const dueByStage = new Map<string, number>()
  const countByStage = new Map<string, number>()
  for (const item of data.items) {
    dueByStage.set(item.stage, (dueByStage.get(item.stage) ?? 0) + item.dueCount)
    countByStage.set(item.stage, (countByStage.get(item.stage) ?? 0) + 1)
  }
  const dueStage = [...dueByStage.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0]
  if (dueStage) return dueStage
  return [...countByStage.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? stages[0]
}

/** 学一学：先读一读（讲解），再记一记（闪卡），最后去练一练——把「学」补进只做题的闭环里 */
export function StudyPage(): React.ReactElement {
  const navigate = useNavigate()
  const showToast = useAppStore((s) => s.showToast)
  const uiMode = useUiMode((s) => s.mode)

  const [overview, setOverview] = useState<StudyOverviewDTO | null>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<Mode>('browse')
  const [selStage, setSelStage] = useState('')
  const [selGrade, setSelGrade] = useState(0)
  const [selSubject, setSelSubject] = useState('')
  const [openChapter, setOpenChapter] = useState('')

  const [lesson, setLesson] = useState<LessonDTO | null>(null)
  const [lessonBusy, setLessonBusy] = useState(false)
  const [fallbackNote, setFallbackNote] = useState<string | null>(null)

  const [cards, setCards] = useState<LessonDueCardDTO[]>([])
  const [cardIdx, setCardIdx] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [doneCount, setDoneCount] = useState({ remembered: 0, forgot: 0 })

  const loadOverview = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.lessonOverview()
      setOverview(data)
      setSelStage((prev) => prev || pickDefaultStage(data))
    } catch (err) {
      showToast(errorMessage(err, '读取学习内容失败'), 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadOverview()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const items = overview?.items ?? []
  const stageChoices = useMemo(
    () =>
      [...new Set(items.map((i) => i.stage))].sort(
        (a, b) => EDU_STAGES.indexOf(a as EduStage) - EDU_STAGES.indexOf(b as EduStage)
      ),
    [items]
  )
  const stageItems = useMemo(() => (selStage ? items.filter((i) => i.stage === selStage) : items), [items, selStage])
  const gradeChoices = useMemo(() => [...new Set(stageItems.map((i) => i.grade))].sort((a, b) => a - b), [stageItems])
  const subjectChoices = useMemo(() => [...new Set(stageItems.map((i) => i.subject))], [stageItems])
  const filtered = useMemo(
    () =>
      stageItems.filter(
        (i) => (selGrade === 0 || i.grade === selGrade) && (!selSubject || i.subject === selSubject)
      ),
    [stageItems, selGrade, selSubject]
  )

  const groups = useMemo(() => {
    const map = new Map<
      string,
      { key: string; textbookTitle: string; chapterTitle: string; kps: StudyOverviewDTO['items'] }
    >()
    for (const item of filtered) {
      const key = `${item.textbookId}::${item.chapterId ?? 'none'}`
      const group =
        map.get(key) ??
        { key, textbookTitle: item.textbookTitle, chapterTitle: item.chapterTitle ?? '未分章', kps: [] as StudyOverviewDTO['items'] }
      group.kps.push(item)
      map.set(key, group)
    }
    return [...map.values()]
  }, [filtered])

  const stageDue = useMemo(() => filtered.reduce((s, i) => s + i.dueCount, 0), [filtered])
  const stageCards = useMemo(() => filtered.reduce((s, i) => s + i.cardCount, 0), [filtered])

  /** 记住上次选的学段；没有记录时优先「今天有到期卡片」的学段，否则知识点最多的学段 */
  const changeStage = (stage: string): void => {
    setSelStage(stage)
    setSelGrade(0)
    setSelSubject('')
    try {
      window.localStorage.setItem(STUDY_STAGE_KEY, stage)
    } catch {
      // 隐私模式忽略
    }
  }

  const openLesson = async (kpId: string, refresh = false): Promise<void> => {
    if (lessonBusy) return
    setLessonBusy(true)
    setMode('lesson')
    setFallbackNote(null)
    try {
      const data = await api.lessonGet(kpId, refresh)
      setLesson(data)
      if (data.source === 'local') {
        setFallbackNote('当前是本地讲解（未连接模型或模型没返回合规内容），已按教材原文整理；配置模型后会生成更丰富的讲法。')
      }
    } catch (err) {
      showToast(errorMessage(err, '生成讲解失败，请稍后再试'), 'error')
      setMode('browse')
    } finally {
      setLessonBusy(false)
    }
  }

  const startCards = async (kpId?: string): Promise<void> => {
    setLessonBusy(true)
    try {
      const due = await api.lessonDue({ kpId, limit: 20 })
      if (due.length === 0) {
        showToast(kpId ? '这个知识点的卡片都记住了，晚点再来复习吧' : '现在没有到期卡片，先去读一读新的知识点吧', 'info')
        return
      }
      setCards(due)
      setCardIdx(0)
      setRevealed(false)
      setDoneCount({ remembered: 0, forgot: 0 })
      setMode('cards')
    } catch (err) {
      showToast(errorMessage(err, '打开记忆卡失败'), 'error')
    } finally {
      setLessonBusy(false)
    }
  }

  const review = async (remembered: boolean): Promise<void> => {
    const card = cards[cardIdx]
    if (!card || reviewBusy) return
    setReviewBusy(true)
    try {
      const res = await api.lessonReview({ kpId: card.kpId, cardId: card.cardId, remembered })
      setDoneCount((prev) => ({
        remembered: prev.remembered + (remembered ? 1 : 0),
        forgot: prev.forgot + (remembered ? 0 : 1)
      }))
      showToast(`${remembered ? '记住了' : '没关系'}：${res.nextLabel}`, remembered ? 'success' : 'info')
      if (cardIdx + 1 >= cards.length) {
        setCardIdx(cards.length)
      } else {
        setCardIdx((i) => i + 1)
        setRevealed(false)
      }
      // 顺便刷新一下总览里的到期数
      void api.lessonOverview().then(setOverview).catch(() => undefined)
    } catch (err) {
      showToast(errorMessage(err, '保存复习结果失败'), 'error')
    } finally {
      setReviewBusy(false)
    }
  }

  /* --------------------------------- 卡片模式 --------------------------------- */

  if (mode === 'cards') {
    const card = cards[cardIdx]
    const finished = cardIdx >= cards.length
    return (
      <div className={`study-screen study-screen--focus mode-${uiMode}`}>
        <header className="study-head">
          <button type="button" className="btn" onClick={() => setMode(lesson ? 'lesson' : 'browse')}>
            ← 返回
          </button>
          <span className="pill">记忆卡 · {finished ? '本轮完成' : `第 ${cardIdx + 1} / ${cards.length} 张`}</span>
        </header>

        {finished ? (
          <div className="study-done">
            <h2 className="study-h2">这一轮记完了</h2>
            <p className="muted">
              记住 {doneCount.remembered} 张，需要再来 {doneCount.forgot} 张。记住的卡片会按 1 → 3 → 7 → 14 天的间隔再见面，忘了的 10 分钟后再来一次。
            </p>
            <div className="row row--wrap" style={{ marginTop: 14 }}>
              <button type="button" className="btn btn--primary" onClick={() => void startCards()}>
                再复习到期卡片
              </button>
              <button type="button" className="btn" onClick={() => setMode('browse')}>
                去读新的知识点
              </button>
            </div>
          </div>
        ) : (
          <div className="flashcard-wrap">
            <button
              type="button"
              className={`flashcard${revealed ? ' flashcard--revealed' : ''}`}
              onClick={() => setRevealed((v) => !v)}
              aria-label={revealed ? '收起答案' : '显示答案'}
            >
              <span className="flashcard__from">
                {card.chapterTitle ?? '未分章'} · {card.kpName}
                {card.isNew ? ' · 新卡' : card.box > 0 ? ` · 盒子 ${card.box}` : ''}
              </span>
              <span className="flashcard__front">{card.front}</span>
              {revealed ? (
                <span className="flashcard__back">{card.back}</span>
              ) : (
                <span className="flashcard__hint">先在心里答一遍，再点卡片看答案</span>
              )}
            </button>
            <div className="row row--wrap" style={{ justifyContent: 'center', marginTop: 18 }}>
              <button
                type="button"
                className="btn btn--danger"
                disabled={reviewBusy}
                onClick={() => void review(false)}
              >
                没记住 · 再来
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={reviewBusy}
                onClick={() => void review(true)}
              >
                记住了
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  /* --------------------------------- 讲解模式 --------------------------------- */

  if (mode === 'lesson') {
    return (
      <div className={`study-screen mode-${uiMode}`}>
        <header className="study-head">
          <button type="button" className="btn" onClick={() => setMode('browse')}>
            ← 返回
          </button>
          <span className="pill">{lesson ? `${lesson.textbookTitle}${lesson.chapterTitle ? ` · ${lesson.chapterTitle}` : ''}` : '正在准备讲解…'}</span>
        </header>

        {lessonBusy || !lesson ? (
          <div className="study-loading">
            <span className="spinner" />
            <span className="muted">正在整理讲解和记忆卡…</span>
          </div>
        ) : (
          <article className="lesson-panel">
            <div className="row row--between row--wrap">
              <h2 className="study-h2">{lesson.kpName}</h2>
              <span className={`badge ${lesson.source === 'ai' ? 'badge--lilac' : 'badge--gray'}`}>
                {lesson.source === 'ai' ? `AI 讲解${lesson.modelUsed ? ` · ${lesson.modelUsed}` : ''}` : '本地讲解'}
              </span>
            </div>
            <p className="lesson-summary">{lesson.summary}</p>

            {lesson.points.length > 0 ? (
              <ol className="lesson-points">
                {lesson.points.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ol>
            ) : null}

            {lesson.example ? (
              <div className="lesson-example">
                <b>举个例：</b>
                {lesson.example}
              </div>
            ) : null}

            {lesson.refs.length > 0 ? (
              <div className="lesson-refs">
                <b>教材出处</b>
                {lesson.refs.map((r, i) => (
                  <div key={i} className="quote">
                    {r.page != null ? `第 ${r.page} 页：` : ''}
                    {r.quote}
                  </div>
                ))}
              </div>
            ) : null}

            {fallbackNote ? <div className="alert alert--warn small">{fallbackNote}</div> : null}

            <div className="row row--wrap lesson-actions">
              <button type="button" className="btn btn--primary" disabled={lessonBusy} onClick={() => void startCards(lesson.kpId)}>
                记一记（{lesson.cards.length} 张卡）
              </button>
              <button type="button" className="btn" onClick={() => navigate(`/practice?kp=${lesson.kpId}`)}>
                去练一练
              </button>
              <button type="button" className="btn" disabled={lessonBusy} onClick={() => void openLesson(lesson.kpId, true)}>
                换一种讲法
              </button>
            </div>
          </article>
        )}
      </div>
    )
  }

  /* --------------------------------- 目录模式 --------------------------------- */

  return (
    <div className={`study-screen mode-${uiMode}`}>
      <header className="study-head">
        <button type="button" className="btn" onClick={() => navigate('/')}>
          ← 返回首页
        </button>
        <span className="pill">读一读 · 记一记</span>
        {overview && overview.dueTotal > 0 ? (
          <button type="button" className="btn btn--primary" onClick={() => void startCards()}>
            复习到期卡片（{overview.dueTotal}）
          </button>
        ) : null}
      </header>

      <div className="study-body">
        <h1 className="study-title">{uiMode === 'kid' ? '先读一读，再记一记' : '读一读 · 记一记'}</h1>
        <p className="study-sub">
          读一读：把知识点讲清楚，带教材出处；记一记：用闪卡按 1/3/7/14 天间隔复习；练一练：直接按这个知识点出题。学、记、练都在这一个页面里完成。
        </p>

        <div className="row row--wrap" style={{ gap: 10, marginTop: 12 }}>
          <label className="row small" style={{ gap: 6 }}>
            <span className="label">学段</span>
            <select className="select" style={{ width: 130 }} value={selStage} onChange={(e) => changeStage(e.target.value)}>
              {stageChoices.map((s) => (
                <option key={s} value={s}>
                  {EDU_STAGE_LABEL[s as EduStage] ?? s}
                </option>
              ))}
            </select>
          </label>
          <label className="row small" style={{ gap: 6 }}>
            <span className="label">年级</span>
            <select className="select" style={{ width: 130 }} value={selGrade} onChange={(e) => setSelGrade(Number(e.target.value))}>
              <option value={0}>全部</option>
              {gradeChoices.map((g) => (
                <option key={g} value={g}>
                  {gradeLabelOf(selStage, g)}
                </option>
              ))}
            </select>
          </label>
          <label className="row small" style={{ gap: 6 }}>
            <span className="label">科目</span>
            <select className="select" style={{ width: 150 }} value={selSubject} onChange={(e) => setSelSubject(e.target.value)}>
              <option value="">全部</option>
              {subjectChoices.map((s) => (
                <option key={s} value={s}>
                  {subjectLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <span className="faint small">
            {filtered.length} 个知识点 · 已生成讲解 {filtered.filter((i) => i.hasLesson).length} 个 · 卡片 {stageCards} 张
            {stageDue > 0 ? ` · 今天到期 ${stageDue} 张` : ''}
          </span>
        </div>

        {loading ? (
          <div className="study-loading">
            <span className="spinner" />
            <span className="muted">正在读取知识点…</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="empty" style={{ marginTop: 18 }}>
            还没有可读的内容。先到管理中心上传课本或智能生成教材，解析完成后这里就会出现每一章的讲解与卡片。
          </div>
        ) : (
          <div className="col" style={{ gap: 12, marginTop: 16 }}>
            {groups.map((g) => {
              const due = g.kps.reduce((s, k) => s + k.dueCount, 0)
              const open = openChapter === g.key
              return (
                <section key={g.key} className="study-chapter">
                  <button type="button" className="study-chapter__head" onClick={() => setOpenChapter(open ? '' : g.key)}>
                    <span className="study-chapter__title">
                      <b>{g.chapterTitle}</b>
                      <span className="faint small">
                        {g.textbookTitle} · {g.kps.length} 个知识点
                      </span>
                    </span>
                    <span className="row" style={{ gap: 8 }}>
                      {due > 0 ? <span className="badge badge--sun">到期 {due}</span> : null}
                      <span className="faint">{open ? '收起' : '展开'}</span>
                    </span>
                  </button>
                  {open ? (
                    <div className="study-kp-list">
                      {g.kps.map((k) => (
                        <div key={k.kpId} className="study-kp">
                          <div className="grow">
                            <div className="study-kp__name">{k.kpName}</div>
                            <div className="faint small">
                              {MASTERY_LEVEL_LABEL[k.level]} · 掌握度 {Math.round(k.mastery * 100)}% · 卡片 {k.cardCount} 张
                              {k.dueCount > 0 ? `（到期 ${k.dueCount}）` : ''}
                            </div>
                          </div>
                          <div className="row" style={{ gap: 8 }}>
                            <button type="button" className="btn btn--sm btn--primary" onClick={() => void openLesson(k.kpId)}>
                              {k.hasLesson ? '再读一遍' : '读一读'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={!k.hasLesson}
                              onClick={() => void startCards(k.kpId)}
                            >
                              记一记
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm btn--mint"
                              title="按这个知识点出题"
                              onClick={() => navigate(`/practice?kp=${k.kpId}`)}
                            >
                              练一练
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
