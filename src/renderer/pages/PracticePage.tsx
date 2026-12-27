import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import type {
  AnswerResultDTO,
  PracticeHomeDTO,
  PracticeScopeDTO,
  PracticeSessionDTO,
  QuestionDTO,
  SessionSummaryDTO
} from '@shared/types'
import type { CauseCode } from '@shared/enums'
import {
  CAUSE_TAGS,
  EDU_STAGES,
  EDU_STAGE_LABEL,
  MASTERY_LEVEL_LABEL,
  QUESTION_TYPE_LABEL,
  STAGE_LABEL,
  gradeLabelOf,
  normalizeStage,
  subjectLabel
} from '@shared/enums'
import { api, errorMessage } from '../api/client'
import { CoachPanel } from '../components/CoachPanel'
import { Mascot } from '../components/Mascot'
import { QButton } from '../components/QButton'
import { useAppStore } from '../stores/useAppStore'
import { useUiMode } from '../stores/useUiMode'

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']
const COUNT_CHOICES = [5, 10, 15, 20]
const SCOPE_STORAGE_KEY = 'studybuddy.practice.scope.v2'

interface SavedScope {
  stage: string
  grade: number
  subject: string
  unit: string
  weakOnly: boolean
  count: number
}

function loadSavedScope(): SavedScope | null {
  try {
    const raw = window.localStorage.getItem(SCOPE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SavedScope>
    return {
      stage: typeof parsed.stage === 'string' ? parsed.stage : '',
      grade: typeof parsed.grade === 'number' ? parsed.grade : 0,
      subject: typeof parsed.subject === 'string' ? parsed.subject : '',
      unit: typeof parsed.unit === 'string' ? parsed.unit : '',
      weakOnly: parsed.weakOnly === true,
      count: typeof parsed.count === 'number' ? parsed.count : 10
    }
  } catch {
    return null
  }
}

/** 学生答题页：全屏、大按钮；每次作答即时保存，退出后回来可断点续练 */
export function PracticePage(): React.ReactElement {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const showToast = useAppStore((s) => s.showToast)
  const uiMode = useUiMode((s) => s.mode)
  // 追问边栏：打开后右侧让出位置，问的内容只针对当前这道题

  const [booting, setBooting] = useState(true)
  const [home, setHome] = useState<PracticeHomeDTO | null>(null)
  const [session, setSession] = useState<PracticeSessionDTO | null>(null)
  const [idx, setIdx] = useState(0)
  const [selected, setSelected] = useState('')
  const [multiSelected, setMultiSelected] = useState<string[]>([])
  const [revealed, setRevealed] = useState(0)
  const [result, setResult] = useState<AnswerResultDTO | null>(null)
  const [summary, setSummary] = useState<SessionSummaryDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [listening, setListening] = useState(false)
  const listeningRef = useRef(false)
  const [ttsOn, setTtsOn] = useState(true)
  const [voiceOn, setVoiceOn] = useState(true)
  const questionStart = useRef<number>(Date.now())

  // 学生自己选学习范围：默认一键开始（按学习进度自动挑题），需要时才展开细化
  const [scope, setScope] = useState<PracticeScopeDTO | null>(null)
  const [selStage, setSelStage] = useState('')
  const [selGrade, setSelGrade] = useState(0)
  const [selSubject, setSelSubject] = useState('')
  const [selUnit, setSelUnit] = useState('')
  const [weakOnly, setWeakOnly] = useState(false)
  const [qCount, setQCount] = useState(10)
  const [customOpen, setCustomOpen] = useState(false)
  // 答题过程中随时换进度：直接跳到别的章节开新的一组
  const [jumpOpen, setJumpOpen] = useState(false)

  const resetQuestionState = useCallback(() => {
    setSelected('')
    setMultiSelected([])
    setRevealed(0)
    setResult(null)
    questionStart.current = Date.now()
  }, [])

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const [h, active, settings, scopeData] = await Promise.all([
          api.practiceHome(),
          api.practiceActive(),
          api.settingsGetAll(),
          api.practiceScope().catch(() => null)
        ])
        if (!alive) return
        setHome(h)
        if (scopeData) {
          setScope(scopeData)
          const saved = loadSavedScope()
          if (saved) {
            const stageOk = !saved.stage || scopeData.stages.includes(saved.stage)
            const gradeOk = saved.grade === 0 || scopeData.grades.includes(saved.grade)
            const subjectOk = !saved.subject || scopeData.subjects.includes(saved.subject)
            setSelStage(stageOk ? saved.stage : '')
            setSelGrade(gradeOk ? saved.grade : 0)
            setSelSubject(subjectOk ? saved.subject : '')
            setSelUnit(saved.unit)
            setWeakOnly(saved.weakOnly)
            setQCount(COUNT_CHOICES.includes(saved.count) ? saved.count : 10)
          }
        }
        // 语音功能默认不自动播放、不后台监听；仅当管理员/学生未关闭时显示按钮，按住才开麦克风
        setTtsOn(settings.tts_enabled !== false)
        setVoiceOn(settings.voice_enabled !== false)
        if (active && active.session.status === 'in_progress') {
          setSession(active)
          setIdx(Math.min(active.session.currentIndex, Math.max(0, active.questions.length - 1)))
          questionStart.current = Date.now()
        }
      } catch (err) {
        if (alive) setLoadError(errorMessage(err, '加载练习失败'))
      } finally {
        if (alive) setBooting(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  // 离开答题页时停止朗读并释放按住说话的识别会话
  useEffect(() => {
    return () => {
      void api.voiceStop().catch(() => undefined)
      if (listeningRef.current) {
        listeningRef.current = false
        void api.voiceListenStop().catch(() => undefined)
      }
    }
  }, [])

  // 学段筛选后，只剩下这个学段里的年级与科目（自定义科目也会出现在这里）
  const kpsInStage = useMemo(() => {
    const all = scope?.kps ?? []
    return selStage ? all.filter((k) => k.stage === selStage) : all
  }, [scope, selStage])

  const gradeChoices = useMemo(
    () => [...new Set(kpsInStage.map((k) => k.grade))].sort((a, b) => a - b),
    [kpsInStage]
  )

  const subjectChoices = useMemo(() => [...new Set(kpsInStage.map((k) => k.subject))], [kpsInStage])

  const kpOptions = useMemo(() => {
    return kpsInStage.filter(
      (k) => (selGrade === 0 || k.grade === selGrade) && (!selSubject || k.subject === selSubject)
    )
  }, [kpsInStage, selGrade, selSubject])

  // 换学段/年级/科目后，原来选的年级科目单元可能不存在了，自动回到「全部」
  useEffect(() => {
    if (selGrade !== 0 && !gradeChoices.includes(selGrade)) setSelGrade(0)
    if (selSubject && !subjectChoices.includes(selSubject)) setSelSubject('')
  }, [gradeChoices, subjectChoices, selGrade, selSubject])

  // 单元（章节）列表：把几十个知识点归到十几个单元里，学生只需选单元
  const unitOptions = useMemo(() => {
    const seen: string[] = []
    for (const k of kpOptions) {
      const name = k.chapterTitle ?? '其他'
      if (!seen.includes(name)) seen.push(name)
    }
    return seen
  }, [kpOptions])

  // 换年级/科目后，原来选的单元可能不存在了，自动回到整本教材
  useEffect(() => {
    if (selUnit && !unitOptions.includes(selUnit)) setSelUnit('')
  }, [unitOptions, selUnit])

  const targetKpIds = useMemo(() => {
    let list = kpOptions
    if (selUnit) list = list.filter((k) => (k.chapterTitle ?? '其他') === selUnit)
    if (weakOnly) list = list.filter((k) => k.level !== 'mastered')
    return list.map((k) => k.id)
  }, [kpOptions, selUnit, weakOnly])

  // 记住学生这次选的范围，下次进来直接沿用
  useEffect(() => {
    try {
      window.localStorage.setItem(
        SCOPE_STORAGE_KEY,
        JSON.stringify({
          stage: selStage,
          grade: selGrade,
          subject: selSubject,
          unit: selUnit,
          weakOnly,
          count: qCount
        })
      )
    } catch {
      // 本地存储不可用时忽略，不影响练习
    }
  }, [selStage, selGrade, selSubject, selUnit, weakOnly, qCount])

  const startNew = async (
    mode: 'practice' | 'mistake' = 'practice',
    override?: { kpIds?: string[]; count?: number }
  ): Promise<void> => {
    if (starting) return
    setStarting(true)
    setLoadError(null)
    try {
      // 只要学生指定了学段/年级/科目/单元/只练不熟，就把范围收窄到选中的知识点
      const narrowed =
        mode === 'practice' &&
        (selStage !== '' || selGrade !== 0 || selSubject !== '' || selUnit !== '' || weakOnly)
      const kpIds = override?.kpIds ?? (narrowed ? targetKpIds : undefined)
      const s = await api.practiceStart({
        mode,
        count: override?.count ?? qCount,
        kpIds: kpIds && kpIds.length > 0 ? kpIds : undefined
      })
      setSummary(null)
      setSession(s)
      setIdx(0)
      resetQuestionState()
    } catch (err) {
      setLoadError(errorMessage(err, '开始练习失败，请稍后再试'))
    } finally {
      setStarting(false)
    }
  }

  // 章节进度清单：按教材 → 章节汇总，答题中随时可以换到任意一章开新的一组
  const jumpChapters = useMemo(() => {
    const map = new Map<
      string,
      { key: string; textbookTitle: string; chapterTitle: string; kpIds: string[]; total: number; mastered: number; questions: number }
    >()
    for (const k of scope?.kps ?? []) {
      const key = `${k.textbookId}::${k.chapterId ?? 'none'}`
      const item =
        map.get(key) ??
        {
          key,
          textbookTitle: k.textbookTitle,
          chapterTitle: k.chapterTitle ?? '未分章',
          kpIds: [],
          total: 0,
          mastered: 0,
          questions: 0
        }
      item.kpIds.push(k.id)
      item.total += 1
      if (k.level === 'mastered') item.mastered += 1
      item.questions += k.questionCount ?? 0
      map.set(key, item)
    }
    return [...map.values()]
  }, [scope])

  const jumpToChapter = async (kpIds: string[], label: string): Promise<void> => {
    if (starting) return
    setJumpOpen(false)
    if (session && session.session.status === 'in_progress') {
      const ok = window.confirm(`现在切到「${label}」会结束当前这组练习（已答的题和错题都保留），确定吗？`)
      if (!ok) return
    }
    await startNew('practice', { kpIds })
  }

  // 从首页「今天先练还不熟的 N 个小目标」进来时直接开练，学生不用再点第二次
  const autoFocused = useRef(false)
  const focusRequested = searchParams.get('focus') === 'weak'
  useEffect(() => {
    if (!focusRequested || autoFocused.current || booting) return
    if (!home || !home.canStart) return
    autoFocused.current = true
    const kpIds = home.focusKpIds ?? []
    setSearchParams({}, { replace: true })
    void startNew('practice', { kpIds, count: Math.min(10, Math.max(5, kpIds.length * 2)) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequested, booting, home])

  // 从「学一学」的讲解页点「去练一练」进来时，直接按这个知识点开一组
  const autoKp = useRef(false)
  const kpRequested = searchParams.get('kp') ?? ''
  useEffect(() => {
    if (!kpRequested || autoKp.current || booting) return
    if (!home || !home.canStart) return
    autoKp.current = true
    setSearchParams({}, { replace: true })
    void startNew('practice', { kpIds: [kpRequested], count: 8 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kpRequested, booting, home])

  const questions: QuestionDTO[] = session?.questions ?? []
  const q = session && idx < questions.length ? questions[idx] : null
  const total = session?.session.totalCount ?? questions.length

  const buildAnswerText = (): string => {
    if (!q) return ''
    if (q.type === 'multi_choice') return [...multiSelected].sort().join(',')
    return selected.trim()
  }

  const submit = async (): Promise<void> => {
    if (!session || !q || busy || result) return
    const answerText = buildAnswerText()
    if (!answerText) return
    setBusy(true)
    try {
      const timeSpentSec = Math.max(1, Math.round((Date.now() - questionStart.current) / 1000))
      const res = await api.practiceAnswer({
        sessionId: session.session.id,
        questionId: q.id,
        answerText,
        timeSpentSec,
        hintCount: revealed,
        hintsViewed: q.steps.slice(0, revealed)
      })
      setResult(res)
      setSession((prev) =>
        prev
          ? {
              ...prev,
              session: res.session,
              answers: [
                ...prev.answers,
                { questionId: q.id, answerText, isCorrect: res.isCorrect, score: res.score, causeCode: res.cause?.code ?? null }
              ]
            }
          : prev
      )
    } catch (err) {
      showToast(errorMessage(err, '提交答案失败，请重试'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const pickCause = async (code: CauseCode): Promise<void> => {
    if (!session || !q || busy) return
    if (result?.cause?.source === 'self' && result.cause.code === code) return
    setBusy(true)
    try {
      const updated = await api.practiceSetCause(session.session.id, q.id, code)
      setResult(updated)
      setSession((prev) =>
        prev
          ? {
              ...prev,
              answers: prev.answers.map((a) => (a.questionId === q.id ? { ...a, causeCode: code } : a))
            }
          : prev
      )
    } catch (err) {
      showToast(errorMessage(err, '保存错因失败，请重试'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const goNext = async (): Promise<void> => {
    if (!session || !result || busy) return
    if (result.isLast || idx + 1 >= questions.length) {
      setBusy(true)
      try {
        const sum = await api.practiceFinish(session.session.id)
        setSummary(sum)
        setSession(null)
      } catch (err) {
        showToast(errorMessage(err, '生成练习小结失败'), 'error')
      } finally {
        setBusy(false)
      }
      return
    }
    setIdx((i) => i + 1)
    resetQuestionState()
  }

  const toggleMulti = (opt: string): void => {
    setMultiSelected((prev) => (prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt]))
  }

  /* ------------------------------- 加载 / 开始页 ------------------------------- */

  if (booting) {
    return (
      <div className={`practice-screen practice-screen--center mode-${uiMode}`}>
        <span className="spinner" style={{ width: 32, height: 32 }} />
        <span className="muted">正在准备练习…</span>
      </div>
    )
  }

  if (summary) {
    const correctAnswered = summary.kpResults.reduce((s, k) => s + k.correct, 0)
    const answeredCount = summary.kpResults.reduce((s, k) => s + k.total, 0)
    return (
      <div className={`practice-screen practice-screen--center mode-${uiMode}`}>
        <div className="practice-summary">
          {uiMode !== 'adult' ? (
            <div className="summary-mascot">
              <Mascot />
            </div>
          ) : null}
          <h1 className="child-title" style={{ fontSize: uiMode === 'adult' ? 26 : 40 }}>
            {summary.wrongCount === 0
              ? uiMode === 'adult'
                ? '本组全部答对'
                : '全部答对，太棒啦！'
              : uiMode === 'adult'
                ? '本组完成'
                : '练习完成，进步啦！'}
          </h1>
          <p className="child-sub" style={{ fontSize: uiMode === 'adult' ? 15 : 18 }}>
            {summary.encouragement}
          </p>
          <div className="summary-stats">
            <div className="summary-stat">
              <b>
                {correctAnswered} / {answeredCount}
              </b>
              <span>答对题数</span>
            </div>
            <div className="summary-stat">
              <b>{summary.wrongCount}</b>
              <span>本次错题（已收进错题本）</span>
            </div>
            <div className="summary-stat">
              <b>{summary.session.elapsedSec} 秒</b>
              <span>本次总用时</span>
            </div>
          </div>
          {summary.kpResults.length > 0 ? (
            <div className="summary-kps">
              {summary.kpResults.map((k) => (
                <div key={k.kpId} className="summary-kp">
                  <div className="row row--between">
                    <b>{k.kpName}</b>
                    <span className="badge badge--lilac">
                      {MASTERY_LEVEL_LABEL[k.level]} {Math.round(k.mastery * 100)}%
                    </span>
                  </div>
                  <div className="progress" style={{ marginTop: 6 }}>
                    <div className="progress__bar" style={{ width: `${Math.round(k.mastery * 100)}%` }} />
                  </div>
                  <div className="faint small" style={{ marginTop: 4 }}>
                    答对 {k.correct} / {k.total} 题
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <p className="muted small">{summary.nextSuggestion}</p>
          <div className="row row--wrap" style={{ justifyContent: 'center', marginTop: 6 }}>
            <QButton variant="mint" size="lg" onClick={() => void startNew('practice')} disabled={starting}>
              再练一组
            </QButton>
            <QButton variant="sun" size="lg" onClick={() => navigate('/mistakes')}>
              看看错题
            </QButton>
            <QButton variant="ghost" size="lg" onClick={() => navigate('/')}>
              回首页
            </QButton>
          </div>
        </div>
      </div>
    )
  }

  if (!session || !q) {
    const cannotStart = home !== null && !home.canStart && !loadError
    const stageText = selStage ? EDU_STAGE_LABEL[normalizeStage(selStage)] : '所有学段'
    const gradeText = selGrade === 0 ? '所有年级' : gradeLabelOf(selStage || 'primary', selGrade)
    const subjectText = selSubject ? subjectLabel(selSubject) : '所有科目'
    const unitText = selUnit || '整本教材'
    const weakText = weakOnly ? ' · 只练还不熟的' : ''
    return (
      <div className={`practice-screen practice-screen--center mode-${uiMode}`}>
        <div className="practice-start">
          {uiMode !== 'adult' ? <Mascot /> : null}
          <h1 className="child-title" style={{ fontSize: uiMode === 'adult' ? 26 : 40 }}>
            {cannotStart
              ? '还没有可以练的题目'
              : uiMode === 'adult'
                ? '开始一组练习'
                : uiMode === 'teen'
                  ? '准备好了吗？'
                  : '准备好了吗？'}
          </h1>
          <p className="child-sub" style={{ fontSize: uiMode === 'adult' ? 15 : 18 }}>
            {loadError
              ? loadError
              : cannotStart
                ? (home?.message ?? '请先上传课本或让管理员添加教材，并等解析完成')
                : uiMode === 'adult'
                  ? `按掌握度从「${unitText}」中挑选 ${qCount} 题，优先覆盖薄弱知识点。`
                  : uiMode === 'teen'
                    ? `按你的进度，从「${unitText}」里挑 ${qCount} 道最值得练的题。`
                    : `小助手会按你的学习进度，从「${unitText}」里挑 ${qCount} 道最该练的题～`}
          </p>

          {!cannotStart && scope && scope.kps.length > 0 ? (
            <div className="scope-panel scope-panel--simple">
              <div className="scope-now">
                <span className="scope-now__title">这次练</span>
                <span className="scope-now__value">
                  {stageText === '所有学段' ? '' : `${stageText} · `}
                  {gradeText} · {subjectText} · {unitText}
                  {weakText} · {qCount} 题
                </span>
              </div>

              <button type="button" className="scope-toggle" onClick={() => setCustomOpen((v) => !v)}>
                {customOpen ? '收起设置 ↑' : '换个范围（学段 / 年级 / 科目 / 单元）↓'}
              </button>

              {customOpen ? (
                <div className="scope-form">
                  {scope.stages.length > 1 ? (
                    <label className="scope-field">
                      <span>学段</span>
                      <select
                        value={selStage}
                        onChange={(e) => {
                          setSelStage(e.target.value)
                          setSelGrade(0)
                          setSelSubject('')
                          setSelUnit('')
                        }}
                      >
                        <option value="">全部学段</option>
                        {scope.stages
                          .filter((s): s is (typeof EDU_STAGES)[number] =>
                            (EDU_STAGES as readonly string[]).includes(s)
                          )
                          .map((s) => (
                            <option key={s} value={s}>
                              {EDU_STAGE_LABEL[s]}
                            </option>
                          ))}
                      </select>
                    </label>
                  ) : null}

                  <label className="scope-field">
                    <span>年级</span>
                    <select
                      value={selGrade}
                      onChange={(e) => {
                        setSelGrade(Number(e.target.value))
                        setSelUnit('')
                      }}
                    >
                      <option value={0}>全部年级</option>
                      {gradeChoices.map((g) => (
                        <option key={g} value={g}>
                          {gradeLabelOf(selStage || 'primary', g)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="scope-field">
                    <span>科目</span>
                    <select
                      value={selSubject}
                      onChange={(e) => {
                        setSelSubject(e.target.value)
                        setSelUnit('')
                      }}
                    >
                      <option value="">全部科目</option>
                      {subjectChoices.map((s) => (
                        <option key={s} value={s}>
                          {subjectLabel(s)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="scope-field">
                    <span>单元</span>
                    <select value={selUnit} onChange={(e) => setSelUnit(e.target.value)}>
                      <option value="">整本教材</option>
                      {unitOptions.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="scope-field">
                    <span>题量</span>
                    <select value={qCount} onChange={(e) => setQCount(Number(e.target.value))}>
                      {COUNT_CHOICES.map((n) => (
                        <option key={n} value={n}>
                          {n} 题
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="scope-check">
                    <input type="checkbox" checked={weakOnly} onChange={(e) => setWeakOnly(e.target.checked)} />
                    <span>只练还不熟的知识点</span>
                  </label>

                  <div className="scope-form__hint">
                    {selUnit || weakOnly
                      ? `这个范围里有 ${targetKpIds.length} 个知识点可以出题`
                      : `不限定单元，小助手会从整本教材里按掌握度挑 ${qCount} 道题`}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="row row--wrap" style={{ justifyContent: 'center', marginTop: 6 }}>
            {!cannotStart ? (
              <QButton variant="mint" size="xl" onClick={() => void startNew('practice')} disabled={starting}>
                {starting ? '正在准备…' : '开始练一练'}
              </QButton>
            ) : null}
            <QButton variant="ghost" size="lg" onClick={() => navigate('/')}>
              返回首页
            </QButton>
          </div>
        </div>
      </div>
    )
  }

  const isChoice = q.type === 'single_choice' || q.type === 'true_false' || q.type === 'multi_choice'
  const options = q.type === 'true_false' ? ['正确', '错误'] : (q.options ?? [])
  const answered = !!result
  const canSubmit = !busy && (q.type === 'multi_choice' ? multiSelected.length > 0 : selected.trim().length > 0)
  const correctIs = (opt: string): boolean => {
    if (!result) return false
    if (q.type === 'multi_choice') {
      return result.correctAnswer.split(',').map((s) => s.trim().toUpperCase()).includes(OPTION_LETTERS[options.indexOf(opt)])
    }
    return opt === result.correctAnswer
  }
  const selectedIsWrong = (opt: string): boolean => {
    if (!result) return false
    if (q.type === 'multi_choice') return multiSelected.includes(opt) && !correctIs(opt)
    return selected === opt && !result.isCorrect
  }

  // 朗读题目：仅在点击按钮后调用系统语音（不自动朗读、不联网）
  const speakQuestion = async (): Promise<void> => {
    const optionText =
      q.type === 'true_false'
        ? options.map((o, i) => `${i === 0 ? '正确' : '错误'}：${o}`).join('；')
        : options.map((o, i) => `${OPTION_LETTERS[i]}：${o}`).join('；')
    const text = `${q.stem}${optionText ? `。选项：${optionText}` : ''}`
    try {
      await api.voiceSpeak(text)
    } catch (err) {
      showToast(errorMessage(err, '语音朗读暂时不可用，可以看文字继续答题'), 'info')
    }
  }

  const speakExplanation = async (): Promise<void> => {
    if (!result) return
    const parts = [
      result.isCorrect ? '答对啦，真棒！' : `正确答案是：${result.correctAnswer}。`,
      result.explanation ?? '',
      ...result.steps.slice(0, 2)
    ]
    try {
      await api.voiceSpeak(parts.filter(Boolean).join(' '))
    } catch (err) {
      showToast(errorMessage(err, '语音朗读暂时不可用，可以看文字继续学习'), 'info')
    }
  }

  // 按住说话：按下才开始识别，松开立即结束并释放麦克风；失败时提示改用键盘
  const startListen = async (): Promise<void> => {
    if (answered || !voiceOn || listeningRef.current) return
    try {
      const res = await api.voiceListenStart()
      if (!res.started) {
        showToast(res.error ?? '语音识别暂时不可用，请直接用键盘写答案', 'info')
        return
      }
      listeningRef.current = true
      setListening(true)
    } catch (err) {
      showToast(errorMessage(err, '语音识别暂时不可用，请直接用键盘写答案'), 'info')
    }
  }

  const stopListen = async (): Promise<void> => {
    if (!listeningRef.current) return
    listeningRef.current = false
    setListening(false)
    try {
      const res = await api.voiceListenStop()
      if (res.text) {
        setSelected((prev) => (prev ? `${prev}${res.text}` : (res.text as string)))
        showToast(`听到啦：${res.text}`, 'success')
      } else {
        showToast(res.error ?? '没有听清，请靠近麦克风再说一次，或者直接用键盘写答案', 'info')
      }
    } catch (err) {
      showToast(errorMessage(err, '语音识别失败，请直接用键盘写答案'), 'info')
    }
  }

  return (
    <div className={`practice-screen mode-${uiMode} coach-open`}>
      <header className="practice-top">
        <button type="button" className="practice-back" onClick={() => navigate('/')}>
          ← 返回首页
        </button>
        <div className="practice-progress">
          <div className="practice-dots" aria-label={`第 ${idx + 1} 题，共 ${total} 题`}>
            {questions.map((item, i) => {
              const isDone = i < idx || (i === idx && answered)
              const wasWrong = session.answers.some((a) => a.questionId === item.id && !a.isCorrect)
              return <span key={item.id} className={`dot ${isDone ? (wasWrong ? 'dot--retry' : 'dot--done') : i === idx ? 'dot--now' : ''}`} />
            })}
          </div>
          <span className="practice-count">
            第 {idx + 1} / {total} 题
          </span>
        </div>
        <div className="row">
          <button
            type="button"
            className="coach-toggle"
            onClick={() => setJumpOpen(true)}
            title="换到别的章节或按当前进度重开一组"
          >
            📚 {uiMode === 'kid' ? '换个内容' : '换进度 / 章节'}
          </button>
          {session.session.mode === 'review' ? <span className="badge badge--lilac">🔁 变式复习</span> : null}
          {session.session.mode === 'mistake' ? <span className="badge badge--sun">错题复习</span> : null}
          <span className={`badge stage-badge stage-badge--${q.stage}`}>{STAGE_LABEL[q.stage]}</span>
        </div>
      </header>

      <main className="practice-main">
        <motion.div key={q.id} className="practice-qcard" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}>
          <div className="q-meta">
            <span className="badge badge--lilac">{QUESTION_TYPE_LABEL[q.type]}</span>
            {q.kpName ? <span className="chip">知识点：{q.kpName}</span> : null}
            {q.source === 'ai' ? <span className="chip chip--ai">AI 出题 · 来自课本</span> : <span className="chip">课本同步题</span>}
            {ttsOn ? (
              <button type="button" className="q-speak" onClick={() => void speakQuestion()} aria-label="朗读题目">
                🔊 读题
              </button>
            ) : null}
          </div>
          <h2 className="q-stem">{q.stem}</h2>

          {isChoice ? (
            <div className={`q-options ${q.type === 'true_false' ? 'q-options--tf' : ''}`}>
              {options.map((opt, i) => {
                const isSel = q.type === 'multi_choice' ? multiSelected.includes(opt) : selected === opt
                const stateCls = answered
                  ? correctIs(opt)
                    ? 'opt-btn--correct'
                    : selectedIsWrong(opt)
                      ? 'opt-btn--wrong'
                      : ''
                  : isSel
                    ? 'opt-btn--selected'
                    : ''
                return (
                  <button
                    key={opt}
                    type="button"
                    className={`opt-btn ${stateCls}`}
                    disabled={answered}
                    onClick={() => {
                      if (q.type === 'multi_choice') toggleMulti(opt)
                      else setSelected(opt)
                    }}
                  >
                    <span className="opt-btn__key">{q.type === 'true_false' ? (i === 0 ? '✓' : '✗') : OPTION_LETTERS[i]}</span>
                    <span className="opt-btn__text">{opt}</span>
                    {answered && correctIs(opt) ? <span className="opt-btn__mark">✓</span> : null}
                  </button>
                )
              })}
              {q.type === 'multi_choice' ? <p className="hint">这道题可以选多个答案哦，选好后点“提交答案”。</p> : null}
            </div>
          ) : q.type === 'fill_blank' ? (
            <div className="q-input-wrap">
              <input
                className="answer-input"
                autoFocus
                value={selected}
                disabled={answered}
                onChange={(e) => setSelected(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
                placeholder="把答案写在这里…"
                aria-label="填写答案"
              />
              {voiceOn && !answered ? (
                <button
                  type="button"
                  className={`q-mic${listening ? ' q-mic--on' : ''}`}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    void startListen()
                  }}
                  onPointerUp={() => void stopListen()}
                  onPointerLeave={() => {
                    if (listeningRef.current) void stopListen()
                  }}
                  onPointerCancel={() => void stopListen()}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label="按住说话输入答案"
                >
                  🎤 {listening ? '松开结束' : '按住说'}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="q-input-wrap">
              <textarea
                className="answer-input answer-input--area"
                rows={3}
                autoFocus
                value={selected}
                disabled={answered}
                onChange={(e) => setSelected(e.target.value)}
                placeholder="用自己的话写一写…"
                aria-label="简答题答案"
              />
              {voiceOn && !answered ? (
                <button
                  type="button"
                  className={`q-mic${listening ? ' q-mic--on' : ''}`}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    void startListen()
                  }}
                  onPointerUp={() => void stopListen()}
                  onPointerLeave={() => {
                    if (listeningRef.current) void stopListen()
                  }}
                  onPointerCancel={() => void stopListen()}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label="按住说话输入答案"
                >
                  🎤 {listening ? '松开结束' : '按住说'}
                </button>
              ) : null}
            </div>
          )}

          {q.steps.length > 0 && !answered ? (
            <div className="hint-zone">
              <QButton variant="sun" size="md" onClick={() => setRevealed((r) => Math.min(r + 1, q.steps.length))} disabled={revealed >= q.steps.length}>
                {revealed >= q.steps.length ? '提示已全部显示' : revealed === 0 ? '💡 给我一点提示' : '💡 再给我一点提示'}
              </QButton>
              {revealed > 0 ? (
                <ol className="hint-list">
                  {q.steps.slice(0, revealed).map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              ) : null}
              {revealed > 0 && revealed < q.steps.length ? <p className="hint">已经看了 {revealed} 条提示，再想一想吧～</p> : null}
            </div>
          ) : null}

          {!answered ? (
            <div className="q-actions">
              <QButton variant="mint" size="xl" onClick={() => void submit()} disabled={!canSubmit}>
                {busy ? '正在提交…' : '提交答案'}
              </QButton>
            </div>
          ) : (
            <motion.div
              className={`feedback ${result!.isCorrect ? 'feedback--ok' : 'feedback--retry'}`}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <div className="feedback-head">
                <span className="feedback-emoji">{result!.isCorrect ? '🎉' : '💪'}</span>
                <span>{result!.encouragement}</span>
              </div>

              {result!.isCorrect ? (
                <div className="feedback-row">
                  <b>知识点掌握度</b>
                  <span>
                    {Math.round(result!.kp.mastery * 100)}%（{MASTERY_LEVEL_LABEL[result!.kp.level]}）
                    {result!.kp.masteryDelta > 0 ? ` · 比之前提升 ${Math.round(result!.kp.masteryDelta * 100)}%` : ''}
                  </span>
                </div>
              ) : (
                <>
                  <div className="feedback-row">
                    <b>正确答案</b>
                    <span>{result!.correctAnswer}</span>
                  </div>
                  <div className="feedback-row">
                    <b>你的答案</b>
                    <span className="feedback-wrong">{buildAnswerText()}</span>
                  </div>
                  {result!.explanation ? <div className="feedback-explain">{result!.explanation}</div> : null}
                  {result!.steps.length > 0 ? (
                    <ol className="hint-list">
                      {result!.steps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  ) : null}
                  {result!.mistake ? (
                    <div className="mistake-note">
                      {result!.mistake.merged
                        ? `这道题已经收进错题本啦（累计错过 ${result!.mistake.occurrenceCount} 次），弄懂它就赚到啦！`
                        : '这道题已经帮你收进错题本，过几天再复习一次会记得更牢。'}
                    </div>
                  ) : null}
                  {result!.cause ? (
                    <div className="cause-picker">
                      <div className="cause-picker__title">这次出错是因为什么呢？选一选，下次就能提醒自己啦</div>
                      <div className="cause-chips">
                        {CAUSE_TAGS.map((c) => (
                          <button
                            key={c.code}
                            type="button"
                            className={`cause-chip ${result!.cause?.code === c.code ? 'cause-chip--active' : ''}`}
                            disabled={busy}
                            onClick={() => void pickCause(c.code)}
                          >
                            {c.name}
                          </button>
                        ))}
                      </div>
                      <p className="hint">
                        {result!.cause.source === 'self'
                          ? `已记下你的选择：${result!.cause.rationale}`
                          : `小助手的判断：${result!.cause.rationale}`}
                      </p>
                    </div>
                  ) : null}
                </>
              )}

              <div className="q-actions">
                {ttsOn ? (
                  <QButton variant="ghost" size="lg" onClick={() => void speakExplanation()}>
                    🔊 听讲解
                  </QButton>
                ) : null}
                <QButton variant={result!.isCorrect ? 'mint' : 'primary'} size="xl" onClick={() => void goNext()} disabled={busy}>
                  {result!.isLast ? '完成练习' : '下一题 →'}
                </QButton>
              </div>
            </motion.div>
          )}
        </motion.div>
      </main>

      {jumpOpen ? (
        <div className="modal-mask" onClick={() => setJumpOpen(false)}>
          <div className="modal modal--wide" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="modal-close" onClick={() => setJumpOpen(false)} aria-label="关闭">
              ×
            </button>
            <h3 className="modal-title">选择进度 / 章节</h3>
            <p className="muted small" style={{ marginBottom: 12, lineHeight: 1.7 }}>
              想练哪一章就点哪一章，会按这一章的知识点开新的一组题；选「按当前进度」则继续由系统挑还不熟的内容。
            </p>
            <div className="row row--wrap" style={{ gap: 8, marginBottom: 12 }}>
              <button
                type="button"
                className="btn btn--primary"
                disabled={starting}
                onClick={() => {
                  setJumpOpen(false)
                  void startNew('practice')
                }}
              >
                ▶ 按当前进度（推荐）
              </button>
              <button
                type="button"
                className="btn"
                disabled={starting}
                onClick={() => {
                  setJumpOpen(false)
                  navigate('/')
                }}
              >
                回首页调整范围
              </button>
            </div>
            {jumpChapters.length === 0 ? (
              <div className="faint small">还没有可选章节，先在教材库上传/生成教材。</div>
            ) : (
              <div className="scope-list" style={{ maxHeight: 380, overflowY: 'auto' }}>
                {jumpChapters.map((c) => {
                  const pct = c.total > 0 ? Math.round((c.mastered / c.total) * 100) : 0
                  return (
                    <button
                      key={c.key}
                      type="button"
                      className="jump-item"
                      disabled={starting}
                      onClick={() => void jumpToChapter(c.kpIds, `${c.textbookTitle} · ${c.chapterTitle}`)}
                    >
                      <span className="jump-item__main">
                        <b>{c.chapterTitle}</b>
                        <span className="faint small">{c.textbookTitle}</span>
                      </span>
                      <span className="jump-item__meta">
                        <span className="badge badge--lilac">
                          已掌握 {c.mastered}/{c.total}
                        </span>
                        <span className="faint small">题库 {c.questions} 题</span>
                        <span className="jump-progress">
                          <span style={{ width: `${pct}%` }} />
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <CoachPanel
        open
        docked
        onClose={() => undefined}
        sessionId={session.session.id}
        questionId={q.id}
        answered={answered}
        kpName={q.kpName ?? null}
        onNotice={showToast}
      />
    </div>
  )
}

