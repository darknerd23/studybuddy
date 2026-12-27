import { useEffect, useRef, useState } from 'react'
import type { CoachAskResultDTO } from '@shared/types'
import { api, errorMessage } from '../api/client'
import { useUiMode } from '../stores/useUiMode'

interface CoachPanelProps {
  open: boolean
  /** 常驻右侧（答题页默认）：不显示关闭按钮，始终可见 */
  docked?: boolean
  onClose?: () => void
  sessionId: string | null
  questionId: string | null
  /** 学生是否已作答：作答后可以让教练讲思路 */
  answered: boolean
  kpName?: string | null
  onNotice: (message: string, kind?: 'info' | 'error' | 'success') => void
}

interface Bubble {
  role: 'user' | 'assistant'
  content: string
  note?: string
}

const OPENERS: Record<'kid' | 'teen' | 'adult', string[]> = {
  kid: ['我没看懂题目', '第一步不知道从哪下手', '给我一点提示'],
  teen: ['我卡在第一步', '这题该用什么方法', '帮我检查我的思路'],
  adult: ['这题的关键点是什么', '我的思路卡在这里', '给我一个方向']
}

/**
 * 答题页追问边栏：对当前题目向 AI 教练提问。
 * 教练遵循苏格拉底式引导（先反问 → 给方向 → 给关键一步），不直接给答案；
 * AI 不可用时用题目自带步骤做本地引导，保证边栏始终有回应。
 */
export function CoachPanel({
  open,
  docked = false,
  onClose,
  sessionId,
  questionId,
  answered,
  kpName,
  onNotice
}: CoachPanelProps): React.ReactElement {
  const uiMode = useUiMode((s) => s.mode)
  const [bubbles, setBubbles] = useState<Bubble[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [remaining, setRemaining] = useState<number | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>(OPENERS[uiMode])
  const listRef = useRef<HTMLDivElement | null>(null)

  // 换题就换一段对话：每道题的追问各自独立
  useEffect(() => {
    setBubbles([])
    setInput('')
    setRemaining(null)
    setSuggestions(OPENERS[uiMode])
  }, [questionId, uiMode])

  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [open, bubbles, busy])

  const ask = async (text: string): Promise<void> => {
    const message = text.trim()
    if (!message || busy) return
    if (remaining === 0) {
      onNotice('这道题问得差不多啦，先自己写一遍再看下一题吧', 'info')
      return
    }
    const history = bubbles.slice(-6).map((b) => ({ role: b.role, content: b.content }))
    setBubbles((prev) => [...prev, { role: 'user', content: message }])
    setInput('')
    setBusy(true)
    try {
      const res: CoachAskResultDTO = await api.coachAsk({
        sessionId,
        questionId,
        message,
        history,
        answered
      })
      setRemaining(res.remaining)
      setSuggestions(res.suggestions.length > 0 ? res.suggestions : OPENERS[uiMode])
      setBubbles((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          note: res.offline
            ? '离线引导（未连接 AI）'
            : res.blocked
              ? '教练不直接给答案，先跟着提示想一想'
              : undefined
        }
      ])
    } catch (err) {
      setBubbles((prev) => [
        ...prev,
        { role: 'assistant', content: errorMessage(err, '教练暂时联系不上，先看看题目里的提示'), note: '发送失败' }
      ])
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside
      className={`coach-panel${open ? ' coach-panel--open' : ''}${docked ? ' coach-panel--docked' : ''}`}
      aria-hidden={!open && !docked}
    >
      <header className="coach-head">
        <div className="grow">
          <div className="coach-title">问教练{docked ? <span className="coach-docked-tag">常驻</span> : null}</div>
          <div className="coach-sub">
            {kpName ? `本题知识点：${kpName}` : '针对这道题提问'}
            {remaining !== null ? ` · 还能问 ${remaining} 次` : ''}
          </div>
        </div>
        {docked ? null : (
          <button type="button" className="coach-close" onClick={onClose} aria-label="收起追问边栏">
            ✕
          </button>
        )}
      </header>

      <div className="coach-body" ref={listRef}>
        {bubbles.length === 0 ? (
          <div className="coach-empty">
            <p>
              {uiMode === 'kid'
                ? '我是教练，不会直接告诉你答案，但会陪你一步步想出来。你想问什么？'
                : '教练只给思路和提示，不直接给答案——自己想出来的记得更牢。'}
            </p>
            {answered ? <p className="faint small">你已经作答，可以问问「为什么这样做」。</p> : null}
          </div>
        ) : null}
        {bubbles.map((b, i) => (
          <div key={i} className={`coach-msg coach-msg--${b.role}`}>
            <div className="coach-bubble">{b.content}</div>
            {b.note ? <div className="coach-note">{b.note}</div> : null}
          </div>
        ))}
        {busy ? (
          <div className="coach-msg coach-msg--assistant">
            <div className="coach-bubble coach-bubble--typing">教练正在想怎么引导你…</div>
          </div>
        ) : null}
      </div>

      <div className="coach-quick">
        {suggestions.slice(0, 3).map((s) => (
          <button key={s} type="button" className="coach-chip" onClick={() => void ask(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>

      <div className="coach-input">
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void ask(input)
            }
          }}
          placeholder={uiMode === 'kid' ? '把你想问的写在这里…' : '描述你卡住的地方（Enter 发送）'}
          aria-label="向教练提问"
        />
        <button type="button" className="btn btn--primary" onClick={() => void ask(input)} disabled={busy || !input.trim()}>
          发送
        </button>
      </div>
    </aside>
  )
}
