import { useEffect } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { ParentGate } from '../components/ParentGate'
import { useAppStore } from '../stores/useAppStore'

const NAV_ITEMS = [
  { to: '/parent', label: '总览', icon: '◎', end: true },
  { to: '/parent/learners', label: '学习者', icon: '☺', end: false },
  { to: '/parent/textbooks', label: '教材库', icon: '▤', end: false },
  { to: '/parent/knowledge', label: '知识图谱', icon: '❖', end: false },
  { to: '/parent/questions', label: '题目审核', icon: '✎', end: false },
  { to: '/parent/report', label: '学习报告', icon: '▦', end: false },
  { to: '/parent/homework', label: '作业照片', icon: '▧', end: false },
  { to: '/parent/weakness', label: '薄弱点看板', icon: '◉', end: false },
  { to: '/parent/models', label: '模型配置', icon: '✦', end: false },
  { to: '/parent/data', label: '数据与备份', icon: '⛁', end: false }
]

/** 管理中心外层布局：未解锁时展示管理员门；解锁后可管理教材、模型与数据 */
export function ParentArea(): React.ReactElement {
  const navigate = useNavigate()
  const unlocked = useAppStore((s) => s.parentUnlocked)
  const unlockParent = useAppStore((s) => s.unlockParent)
  const lockParent = useAppStore((s) => s.lockParent)
  const online = useAppStore((s) => s.online)
  const location = useLocation()

  // 切换管理中心页面时回到顶部，避免停留在上一页的滚动位置
  useEffect(() => {
    if (!unlocked) return
    document.querySelector('.parent-content')?.scrollTo({ top: 0 })
  }, [location.pathname, unlocked])

  if (!unlocked) {
    return (
      <div className="gate-wrap">
        <div className="card" style={{ width: 'min(480px, 100%)' }}>
          <ParentGate
            inline
            onSuccess={unlockParent}
            onCancel={() => {
              lockParent()
              navigate('/')
            }}
          />
        </div>
      </div>
    )
  }

  const goChild = (): void => {
    void api.parentLock().catch(() => undefined)
    lockParent()
    navigate('/')
  }

  const lockOnly = (): void => {
    void api.parentLock()
      .catch(() => undefined)
      .finally(() => lockParent())
  }

  return (
    <div className="parent-shell">
      <aside className="parent-side">
        <div className="parent-brand">
          <span
            style={{
              width: 38,
              height: 38,
              borderRadius: 12,
              background: 'linear-gradient(160deg,#8fc1ff,#3d8bfd)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontSize: 18,
              fontWeight: 900,
              flexShrink: 0
            }}
          >
            学
          </span>
          <span>
            管理中心
            <small>StudyBuddy</small>
          </span>
        </div>

        <nav className="parent-nav">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end}>
              <span aria-hidden style={{ width: 18, textAlign: 'center' }}>
                {item.icon}
              </span>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="parent-side__foot">
          <button type="button" className="btn" onClick={goChild}>
            ← 返回学习端
          </button>
          <button type="button" className="btn" onClick={lockOnly}>
            锁定管理中心
          </button>
        </div>
      </aside>

      <div className="parent-main">
        <header className="parent-topbar">
          <div className="row">
            <span className="badge badge--lilac">管理模式</span>
            <span className={`badge ${online ? 'badge--mint' : 'badge--sun'}`}>{online ? '在线' : '离线'}</span>
            <span className="faint small">学习端不显示本区域；键盘输入仅在管理模式启用</span>
          </div>
          <button type="button" className="btn" onClick={goChild}>
            返回学习端
          </button>
        </header>
        <div className="parent-content">
          <Outlet />
        </div>
      </div>
    </div>
  )
}
