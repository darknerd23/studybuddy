import { useEffect, useState, type FormEvent } from 'react'
import { motion } from 'framer-motion'
import { api, errorMessage } from '../api/client'
import { useAppStore } from '../stores/useAppStore'

interface ParentGateProps {
  /** 嵌入页面时不用弹窗遮罩 */
  inline?: boolean
  onSuccess: () => void
  onCancel?: () => void
}

type Mode = 'set' | 'verify'

/** 管理员门：首次进入设置 4~6 位数字密码，之后验证；连续输错由主进程限速锁定 */
export function ParentGate({ inline = false, onSuccess, onCancel }: ParentGateProps): React.ReactElement {
  const hasPin = useAppStore((s) => s.hasPin)
  const refreshPinStatus = useAppStore((s) => s.refreshPinStatus)
  const [mode, setMode] = useState<Mode | null>(hasPin === null ? null : hasPin ? 'verify' : 'set')
  const [pin, setPin] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [lockedUntil, setLockedUntil] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (hasPin !== null) setMode(hasPin ? 'verify' : 'set')
  }, [hasPin])

  useEffect(() => {
    if (!lockedUntil) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [lockedUntil])

  const remainSec = lockedUntil ? Math.max(0, Math.ceil((Date.parse(lockedUntil) - now) / 1000)) : 0

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !mode) return
    setError(null)
    if (mode === 'set') {
      if (!/^\d{4,6}$/.test(pin)) {
        setError('请设置 4~6 位数字密码')
        return
      }
      if (pin !== confirm) {
        setError('两次输入的密码不一致')
        return
      }
      setBusy(true)
      try {
        await api.parentSetPin(pin)
        await refreshPinStatus()
        useAppStore.getState().showToast('管理密码已设置，请牢记', 'success')
        onSuccess()
      } catch (err) {
        setError(errorMessage(err, '设置密码失败'))
      } finally {
        setBusy(false)
      }
      return
    }
    if (remainSec > 0) return
    setBusy(true)
    try {
      const res = await api.parentVerifyPin(pin)
      if (res.ok) {
        onSuccess()
      } else {
        setError(res.message ?? '密码不正确')
        if (res.lockedUntil) {
          setLockedUntil(res.lockedUntil)
          setNow(Date.now())
        }
        setPin('')
      }
    } catch (err) {
      setError(errorMessage(err, '验证失败'))
    } finally {
      setBusy(false)
    }
  }

  const body = (
    <>
      <h3 className="modal-title">{mode === 'set' ? '设置管理密码' : '管理员验证'}</h3>
      <p className="muted small" style={{ marginBottom: 8 }}>
        {mode === 'set'
          ? '请设置 4~6 位数字密码。设置、删除、模型配置、作业照片上传等操作都需要通过管理员验证。'
          : '请输入管理密码。管理中心用于管理教材、题库与学习者，学习界面无需密码。'}
      </p>
      <form onSubmit={submit} className="col" style={{ gap: 12 }}>
        <input
          className="pin-input"
          type="password"
          inputMode="numeric"
          autoFocus
          maxLength={6}
          placeholder="• • • •"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          disabled={busy}
          aria-label="管理密码"
        />
        {mode === 'set' ? (
          <input
            className="pin-input"
            type="password"
            inputMode="numeric"
            maxLength={6}
            placeholder="再输入一次"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ''))}
            disabled={busy}
            aria-label="确认管理密码"
          />
        ) : null}
        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}
        {mode === 'verify' && remainSec > 0 ? (
          <p className="hint">已锁定，请 {remainSec} 秒后再试</p>
        ) : null}
        <div className="row" style={{ justifyContent: 'center', marginTop: 4 }}>
          {onCancel ? (
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              取消
            </button>
          ) : null}
          <button type="submit" className="btn btn--primary" disabled={busy || (mode === 'verify' && remainSec > 0)}>
            {busy ? <span className="spinner spinner--light" /> : null}
            {mode === 'set' ? '设置并进入' : '验证并进入'}
          </button>
        </div>
      </form>
    </>
  )

  if (inline) {
    return (
      <motion.div className="gate-card" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
        {body}
      </motion.div>
    )
  }

  return (
    <div className="modal-mask" onClick={onCancel}>
      <motion.div
        className="modal"
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        onClick={(e) => e.stopPropagation()}
      >
        {onCancel ? (
          <button type="button" className="modal-close" onClick={onCancel} aria-label="关闭">
            ×
          </button>
        ) : null}
        {body}
      </motion.div>
    </div>
  )
}
