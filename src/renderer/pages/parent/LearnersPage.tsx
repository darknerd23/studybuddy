import { useCallback, useEffect, useState } from 'react'
import type { LearnerProfileDTO } from '@shared/types'
import { api, errorMessage } from '../../api/client'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { QButton } from '../../components/QButton'
import { useAppStore } from '../../stores/useAppStore'
import { formatDateTime } from '../../utils/format'

const MAX_LEARNERS = 5

/** 管理中心 · 学习者管理：最多 5 个学生，各自独立的学习内容与进度 */
export function LearnersPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const [learners, setLearners] = useState<LearnerProfileDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [removeTarget, setRemoveTarget] = useState<LearnerProfileDTO | null>(null)
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const list = await api.learnerList()
      setLearners(list)
    } catch (err) {
      showToast(errorMessage(err, '读取学习者列表失败'), 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void load()
  }, [load])

  const create = async (): Promise<void> => {
    const name = newName.trim()
    if (!name) {
      showToast('先给学习者起个名字吧', 'info')
      return
    }
    setBusy(true)
    try {
      await api.learnerCreate({ name })
      setNewName('')
      await load()
      showToast(`已添加「${name}」，可以切换到 ta 开始新的学习记录`, 'success')
    } catch (err) {
      showToast(errorMessage(err, '添加学习者失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveRename = async (id: string): Promise<void> => {
    const name = editingName.trim()
    if (!name) {
      setEditingId(null)
      return
    }
    setBusy(true)
    try {
      await api.learnerRename({ id, name })
      setEditingId(null)
      await load()
      showToast('名字已更新', 'success')
    } catch (err) {
      showToast(errorMessage(err, '重命名失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const doRemove = async (): Promise<void> => {
    if (!removeTarget) return
    setBusy(true)
    try {
      await api.learnerRemove(removeTarget.id)
      setRemoveTarget(null)
      await load()
      showToast('已移除该学习者（数据已归档，未被覆盖）', 'success')
    } catch (err) {
      showToast(errorMessage(err, '移除失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const doSwitch = async (learner: LearnerProfileDTO): Promise<void> => {
    if (learner.active) return
    setBusy(true)
    setSwitchingTo(learner.name)
    try {
      const result = await api.learnerSwitch(learner.id)
      if (!result.restarting) {
        await load()
        showToast(`已切换到「${result.name}」`, 'success')
      }
    } catch (err) {
      setSwitchingTo(null)
      showToast(errorMessage(err, '切换学习者失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const full = learners.length >= MAX_LEARNERS

  return (
    <div className="col" style={{ gap: 20 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">学习者管理</h1>
          <p className="page-desc">
            最多 5 个学习者，每人一套独立的数据：教材、错题、掌握度、练习进度互不干扰。切换后应用会自动重启。
          </p>
        </div>
        <span className="badge badge--lilac">
          {learners.length} / {MAX_LEARNERS}
        </span>
      </div>

      <div className="card">
        <div className="section-head">
          <h2 className="section-title">全部学习者</h2>
          <span className="faint small">{loading ? '读取中…' : '当前学习者会标注在学习端首页'}</span>
        </div>

        <div className="col" style={{ gap: 10 }}>
          {learners.map((learner) => (
            <div key={learner.id} className="learner-row">
              <div className="learner-avatar" aria-hidden>
                {learner.name.slice(0, 1)}
              </div>
              <div className="grow">
                {editingId === learner.id ? (
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      className="input"
                      value={editingName}
                      autoFocus
                      maxLength={16}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void saveRename(learner.id)
                        if (e.key === 'Escape') setEditingId(null)
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      onClick={() => void saveRename(learner.id)}
                      disabled={busy}
                    >
                      保存
                    </button>
                    <button type="button" className="btn btn--sm" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="row" style={{ gap: 8 }}>
                      <b style={{ fontSize: 16 }}>{learner.name}</b>
                      {learner.active ? <span className="badge badge--mint">当前使用</span> : null}
                      {learner.primary ? <span className="badge">主档案</span> : null}
                    </div>
                    <div className="faint small">创建于 {formatDateTime(learner.createdAt)}</div>
                  </>
                )}
              </div>

              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => {
                    setEditingId(learner.id)
                    setEditingName(learner.name)
                  }}
                  disabled={busy || editingId === learner.id}
                >
                  改名
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void doSwitch(learner)}
                  disabled={busy || learner.active}
                >
                  {learner.active ? '使用中' : '切换到此'}
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  onClick={() => setRemoveTarget(learner)}
                  disabled={busy || learner.active || learner.primary}
                  title={
                    learner.active
                      ? '不能移除正在使用的学习者'
                      : learner.primary
                        ? '主档案不可移除'
                        : '移除后数据会归档，不会立即删除'
                  }
                >
                  移除
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="row" style={{ gap: 10, marginTop: 16 }}>
          <input
            className="input grow"
            placeholder={full ? `已达上限 ${MAX_LEARNERS} 个` : '新学习者的名字，例如：朵朵'}
            value={newName}
            maxLength={16}
            disabled={full || busy}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void create()
            }}
          />
          <QButton variant="sun" size="md" onClick={() => void create()} disabled={full || busy}>
            ＋ 添加学习者
          </QButton>
        </div>
        <p className="faint small" style={{ marginTop: 10, lineHeight: 1.7 }}>
          新学习者会复制当前的模型配置（省得重新填 API Key），但教材、题库、错题和进度都是全新的。
          原来那一个学习者的数据留在「主档案」里，不会被改动。
        </p>
      </div>

      <ConfirmDialog
        open={!!removeTarget}
        title={`移除学习者「${removeTarget?.name ?? ''}」？`}
        message={'该学习者的教材、题库与学习进度会一起归档到数据目录，不会立刻删除文件；\n如需彻底清理，可在「数据与备份」里处理。'}
        confirmText="移除"
        danger
        busy={busy}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void doRemove()}
      />

      {switchingTo ? (
        <div className="modal-mask">
          <div className="modal">
            <h3 className="modal-title">正在切换到「{switchingTo}」</h3>
            <p className="muted" style={{ lineHeight: 1.7 }}>
              应用会自动重启以加载这套学习数据，请稍等几秒钟，不要手动关闭窗口。
            </p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
