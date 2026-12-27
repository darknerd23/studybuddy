import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import type { LearnerProfileDTO, PracticeHomeDTO } from '@shared/types'
import { api, errorMessage } from '../api/client'
import { Mascot } from '../components/Mascot'
import { ParentGate } from '../components/ParentGate'
import { QButton } from '../components/QButton'
import { useAppStore } from '../stores/useAppStore'
import { useUiMode } from '../stores/useUiMode'

const LONG_PRESS_MS = 1500

interface HomeCopy {
  start: string
  review: string
  mistakes: string
  focusStart: string
  placeholder: string
  noTextbook: string
}

/** 三档界面模式的文案：小朋友用鼓励式口语，少年用轻松，成人用信息型 */
const COPY: Record<'kid' | 'teen' | 'adult', HomeCopy> = {
  kid: {
    start: '练一练',
    review: '今日复习',
    mistakes: '看看错题',
    focusStart: '开始这一练',
    placeholder: '把课本交给小助手，一起把不会的地方变会吧',
    noTextbook: '还没有可用的教材，请管理员先上传课本吧'
  },
  teen: {
    start: '练一练',
    review: '到期复习',
    mistakes: '错题本',
    focusStart: '开始补强',
    placeholder: '上传教材后，这里会按你的进度安排练习',
    noTextbook: '还没有可用的教材，请上传课本或让管理员帮你添加'
  },
  adult: {
    start: '练一练',
    review: '到期复习',
    mistakes: '错题本',
    focusStart: '开始巩固',
    placeholder: '导入教材或让 AI 生成大纲，即可按进度练习',
    noTextbook: '当前没有可用教材，请先在教材库导入或生成'
  }
}

/** 学习端首页：全屏、大按钮、鼠标/语音为主；管理入口隐藏在右下角小锁（长按 1.5 秒） */
export function ChildHome(): React.ReactElement {
  const navigate = useNavigate()
  const info = useAppStore((s) => s.info)
  const online = useAppStore((s) => s.online)
  const showToast = useAppStore((s) => s.showToast)
  const unlockParent = useAppStore((s) => s.unlockParent)
  const uiMode = useUiMode((s) => s.mode)
  const copy = COPY[uiMode]

  const [home, setHome] = useState<PracticeHomeDTO | null>(null)
  const [studyDue, setStudyDue] = useState(0)
  const [gateOpen, setGateOpen] = useState(false)
  const [pressProgress, setPressProgress] = useState(0)
  const pressStart = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)

  // 谁在学：多个学习者共用一台电脑时，学习端顶部显示名字并可直接切换
  const [learners, setLearners] = useState<LearnerProfileDTO[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [switchingName, setSwitchingName] = useState<string | null>(null)

  const activeLearner = learners.find((x) => x.active) ?? null

  useEffect(() => {
    let alive = true
    api
      .learnerList()
      .then((list) => {
        if (alive) setLearners(list)
      })
      .catch(() => {
        if (alive) setLearners([])
      })
    return () => {
      alive = false
    }
  }, [])

  const switchLearner = async (learner: LearnerProfileDTO): Promise<void> => {
    if (learner.active) {
      setPickerOpen(false)
      return
    }
    setSwitchingName(learner.name)
    try {
      const result = await api.learnerSwitch(learner.id)
      if (!result.restarting) {
        setLearners(await api.learnerList())
        setPickerOpen(false)
        setSwitchingName(null)
      }
    } catch (err) {
      setSwitchingName(null)
      showToast(errorMessage(err, '切换失败，请让管理员在管理中心里切换'), 'error')
    }
  }

  useEffect(() => {
    let alive = true
    api
      .lessonOverview()
      .then((data) => {
        if (alive) setStudyDue(data.dueTotal)
      })
      .catch(() => {
        if (alive) setStudyDue(0)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    api
      .practiceHome()
      .then((data) => {
        if (alive) setHome(data)
      })
      .catch(() => {
        if (alive) setHome(null)
      })
    // 每次回到首页都重新判断界面模式（管理员可能刚导入/删除了某学段的教材）
    void useUiMode.getState().load()
    return () => {
      alive = false
    }
  }, [])

  const [startingReview, setStartingReview] = useState(false)


  // 今日「只练还不熟」：一键开练，不需要学生做任何勾选
  const handleFocus = (): void => {
    if (home && !home.canStart) {
      showToast(home.message ?? '还没有可用的教材，请管理员先上传课本哦', 'info')
      return
    }
    navigate('/practice?focus=weak')
  }

  const handleMistakes = (): void => {
    navigate('/mistakes')
  }

  const handleReview = async (): Promise<void> => {
    if (startingReview) return
    setStartingReview(true)
    try {
      const due = home?.dueReviewCount ?? 0
      await api.practiceStart({ mode: 'review', count: Math.max(1, Math.min(5, due)) })
      navigate('/practice')
    } catch (err) {
      showToast(errorMessage(err, '今天没有到期的复习任务，真棒！'), 'info')
      try {
        const fresh = await api.practiceHome()
        setHome(fresh)
      } catch {
        // 忽略刷新失败
      }
    } finally {
      setStartingReview(false)
    }
  }

  const stopPress = useCallback(() => {
    pressStart.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    setPressProgress(0)
  }, [])

  const tick = useCallback(() => {
    if (pressStart.current === null) return
    const progress = Math.min(1, (performance.now() - pressStart.current) / LONG_PRESS_MS)
    setPressProgress(progress)
    if (progress >= 1) {
      pressStart.current = null
      rafRef.current = null
      setPressProgress(0)
      setGateOpen(true)
      return
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  const startPress = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    if (pressStart.current !== null) return
    pressStart.current = performance.now()
    rafRef.current = requestAnimationFrame(tick)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        setGateOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleGateSuccess = (): void => {
    setGateOpen(false)
    unlockParent()
    navigate('/parent')
  }

  const title = (() => {
    const name = activeLearner?.name
    if (uiMode === 'kid') return name ? `今天也要加油学哦，${name}！` : '今天也要加油学哦！'
    if (uiMode === 'teen') return name ? `${name}，今天练点什么？` : '今天练点什么？'
    return name ? `${name}的学习台` : '今天的学习'
  })()

  const subtitle = (() => {
    if (home === null) return copy.placeholder
    if (!home.canStart) return home.message ?? copy.noTextbook
    const pendingInSession = home.activeSession
      ? Math.max(0, home.activeSession.totalCount - home.activeSession.currentIndex)
      : 0
    if (uiMode === 'adult') {
      const parts = [`可用知识点 ${home.kpCount}`]
      if (pendingInSession > 0) parts.push(`未完成 ${pendingInSession} 题`)
      if (home.dueReviewCount > 0) parts.push(`到期复习 ${home.dueReviewCount}`)
      if (home.mistakeCount > 0) parts.push(`错题 ${home.mistakeCount}`)
      return parts.join(' · ')
    }
    if (uiMode === 'teen') {
      if (pendingInSession > 0) return `上次还有 ${pendingInSession} 道题没做完，接着做完吧`
      if (home.dueReviewCount > 0) return `今天有 ${home.dueReviewCount} 道错题到期，先复习一下更牢`
      return `已准备好 ${home.kpCount} 个知识点${home.mistakeCount > 0 ? `，错题本里还有 ${home.pendingMistakes} 道` : '，随时可以开始'}`
    }
    return home.activeSession
      ? `上次的练习还没做完，还有 ${pendingInSession} 道题在等你哦`
      : home.dueReviewCount > 0
        ? `今天有 ${home.dueReviewCount} 道到期错题，先复习一下会记得更牢哦`
        : `已经准备好 ${home.kpCount} 个小知识点，${home.mistakeCount > 0 ? `还有 ${home.pendingMistakes} 道错题等你去复习` : '今天也来闯关练一练吧'}`
  })()

  return (
    <div className={`child-screen mode-${uiMode}`}>
      <div className="child-decor" aria-hidden>
        <span className="blob blob--1" />
        <span className="blob blob--2" />
        <span className="blob blob--3" />
        <span className="blob blob--4" />
      </div>

      <header className="child-top">
        <span className="pill">StudyBuddy</span>
        {learners.length > 1 && activeLearner ? (
          <button type="button" className="pill pill--learner" onClick={() => setPickerOpen(true)}>
            {activeLearner.name} ⌄
          </button>
        ) : null}
        <span className={`pill ${online ? 'pill--ok' : 'pill--warn'}`}>
          {online ? (uiMode === 'kid' ? '已准备好，随时可以开始' : '在线 · AI 可用') : '离线模式：本地功能可用'}
        </span>
      </header>

      <main className="child-main">
        {uiMode !== 'adult' ? (
          <motion.div
            animate={{ y: [0, -10, 0] }}
            transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
            className="child-mascot-wrap"
          >
            <Mascot />
          </motion.div>
        ) : null}
        <h1 className="child-title">{title}</h1>
        <p className="child-sub">{subtitle}</p>
        <div className="child-actions">
          <QButton variant="primary" size="xl" onClick={() => navigate('/study')}>
            {uiMode === 'kid' ? '读一读 · 记一记' : '学一学'}
            {studyDue > 0 ? `（${studyDue}）` : ''}
          </QButton>

          {home && home.dueReviewCount > 0 ? (
            <QButton variant="lilac" size="xl" onClick={() => void handleReview()} disabled={startingReview}>
              {copy.review}（{home.dueReviewCount}）
            </QButton>
          ) : null}
          <QButton variant="sun" size="xl" onClick={handleMistakes}>
            {copy.mistakes}
            {home && home.mistakeCount > 0 ? `（${home.mistakeCount}）` : ''}
          </QButton>
        </div>
        {home && home.canStart && home.focusKpCount > 0 ? (
          <div className="focus-card">
            <div className="grow">
              <div className="focus-card__title">
                {uiMode === 'kid'
                  ? `今天先练还不熟的 ${home.focusKpCount} 个小目标`
                  : uiMode === 'teen'
                    ? `优先补强 ${home.focusKpCount} 个薄弱知识点`
                    : `优先巩固 ${home.focusKpCount} 个薄弱知识点`}
              </div>
              <div className="focus-card__sub">
                {uiMode === 'kid'
                  ? `点一下直接开始，${Math.min(10, Math.max(5, home.focusKpCount * 2))} 道题都从你还没掌握的地方出，不用自己挑。`
                  : `直接从掌握度最低的 ${home.focusKpCount} 个知识点出题，约 ${Math.min(10, Math.max(5, home.focusKpCount * 2))} 题，不需要手动选题。`}
              </div>
            </div>
            <QButton variant="mint" size="lg" onClick={handleFocus}>
              {copy.focusStart}
            </QButton>
          </div>
        ) : null}
        {home && home.dueReviewCount > 0 && uiMode === 'kid' ? (
          <p className="child-review-tip">到期的错题会按遗忘曲线安排复习，趁热打铁记得更牢哦～</p>
        ) : null}
      </main>

      <footer className="child-footer">
        <span>
          StudyBuddy v{info?.version ?? '0.10.2'} · {info?.stage ?? '阶段 12'}
        </span>
        <div
          className="parent-entry"
          role="button"
          aria-label="管理入口：长按 1.5 秒"
          title="管理入口：长按 1.5 秒（或按 Ctrl+Shift+P）"
          onPointerDown={startPress}
          onPointerUp={stopPress}
          onPointerLeave={stopPress}
          onPointerCancel={stopPress}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span className="parent-entry__fill" style={{ width: `${pressProgress * 100}%` }} />
          <span>管理入口 · 长按</span>
        </div>
      </footer>

      {pickerOpen ? (
        <div className="modal-mask" onClick={() => setPickerOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">现在是谁在学呀？</h3>
            <p className="muted small" style={{ marginBottom: 14 }}>
              点一下自己的名字就开始啦，每个人的教材和进度都是分开的。
            </p>
            <div className="col" style={{ gap: 10 }}>
              {learners.map((learner) => (
                <button
                  key={learner.id}
                  type="button"
                  className={`learner-pick${learner.active ? ' learner-pick--on' : ''}`}
                  onClick={() => void switchLearner(learner)}
                  disabled={!!switchingName}
                >
                  <span className="learner-pick__avatar">{learner.name.slice(0, 1)}</span>
                  <span className="learner-pick__name">{learner.name}</span>
                  {learner.active ? <span className="badge badge--mint">正在使用</span> : null}
                </button>
              ))}
            </div>
            {switchingName ? (
              <p className="muted small" style={{ marginTop: 14 }}>
                正在切换到「{switchingName}」，应用会自动重启，请稍等一下…
              </p>
            ) : null}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
              <button type="button" className="btn" onClick={() => setPickerOpen(false)}>
                先不用换
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {gateOpen ? (
        <ParentGate onSuccess={handleGateSuccess} onCancel={() => setGateOpen(false)} />
      ) : null}
    </div>
  )
}