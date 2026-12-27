import { useEffect, useState } from 'react'
import type { BackupDTO } from '@shared/types'
import { BACKUP_REASON_LABEL } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { useAppStore } from '../../stores/useAppStore'
import { formatBytes, formatDateTime } from '../../utils/format'

export function DataPage(): React.ReactElement {
  const info = useAppStore((s) => s.info)
  const showToast = useAppStore((s) => s.showToast)
  const [backups, setBackups] = useState<BackupDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmRestore, setConfirmRestore] = useState<BackupDTO | null>(null)
  const [ttsOn, setTtsOn] = useState(true)
  const [voiceOn, setVoiceOn] = useState(true)

  const load = async (): Promise<void> => {
    try {
      const [rows, settings] = await Promise.all([api.backupList(50), api.settingsGetAll()])
      setBackups(rows)
      setTtsOn(settings.tts_enabled !== false)
      setVoiceOn(settings.voice_enabled !== false)
    } catch (err) {
      showToast(errorMessage(err, '读取备份列表失败'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const createBackup = async (): Promise<void> => {
    if (busy) return
    setBusy('backup')
    try {
      const row = await api.backupCreate()
      showToast(`备份已创建（${formatBytes(row.size)}）`, 'success')
      await load()
    } catch (err) {
      showToast(errorMessage(err, '备份失败'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const restoreBackup = async (): Promise<void> => {
    const target = confirmRestore
    if (!target || busy) return
    setBusy('restore')
    try {
      await api.backupRestore(target.id)
      setConfirmRestore(null)
      showToast(`已恢复到 ${formatDateTime(target.createdAt)} 的数据；恢复前当前数据已自动备份，正在重新加载应用…`, 'success')
      window.setTimeout(() => window.location.reload(), 1000)
    } catch (err) {
      showToast(errorMessage(err, '恢复备份失败'), 'error')
      setBusy(null)
    }
  }

  const toggleVoiceSetting = async (key: 'tts_enabled' | 'voice_enabled', next: boolean): Promise<void> => {
    if (key === 'tts_enabled') setTtsOn(next)
    else setVoiceOn(next)
    try {
      await api.settingsSet(key, next)
      showToast(
        key === 'tts_enabled'
          ? next
            ? '已开启语音朗读：学生点“🔊 读题/听讲解”时才会朗读，不会自动播放'
            : '已关闭语音朗读，学生端不再显示朗读按钮'
          : next
            ? '已开启按住说话：只有按住麦克风按钮时才会开启麦克风'
            : '已关闭按住说话，学生端改为键盘或点选作答',
        'success'
      )
    } catch (err) {
      if (key === 'tts_enabled') setTtsOn(!next)
      else setVoiceOn(!next)
      showToast(errorMessage(err, '保存语音设置失败'), 'error')
    }
  }

  const openDir = async (): Promise<void> => {
    try {
      const res = await api.openDataDir()
      if (!res.opened) showToast(`无法打开目录：${res.error ?? '未知错误'}`, 'error')
    } catch (err) {
      showToast(errorMessage(err, '打开目录失败'), 'error')
    }
  }

  return (
    <div>
      <h1 className="page-title">数据与备份</h1>
      <p className="page-desc">所有学习数据默认保存在本机，支持自动备份、手动备份与从备份恢复；作业照片默认不上传云端，语音朗读使用系统本地能力且不会自动播放。</p>

      <div className="detail-grid" style={{ marginTop: 22 }}>
        <div className="card">
          <div className="section-head">
            <h2 className="section-title">数据位置</h2>
          </div>
          <div className="col" style={{ gap: 10 }}>
            <div>
              <div className="label">数据目录</div>
              <code className="path">{info?.dataDir ?? '—'}</code>
            </div>
            <div>
              <div className="label">数据库文件</div>
              <code className="path">{info?.dbPath ?? '—'}</code>
            </div>
            <div className="row row--wrap" style={{ marginTop: 4 }}>
              <button type="button" className="btn" onClick={() => void openDir()}>
                打开数据目录
              </button>
            </div>
            <div className="alert" style={{ marginTop: 6 }}>
              <div>
                <b>崩溃恢复已启用：</b>如果应用上次异常退出，重新打开时会自动把未完成的解析任务重新排队，并恢复已保存的教材与进度；每次启动还会检查并自动清理、接续中断的任务。
              </div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="section-head">
            <h2 className="section-title">备份（{backups.length}）</h2>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => void createBackup()} disabled={busy !== null}>
              {busy === 'backup' ? <span className="spinner spinner--light" /> : null}
              立即备份
            </button>
          </div>
          <div className="alert alert--mint" style={{ marginBottom: 12 }}>
            <div>
              自动备份策略：每天首次启动时自动备份一次；<b>重新解析、恢复历史版本、删除教材、删除作业照片、恢复备份</b>前都会自动备份。最多保留最近 15 份，旧备份会自动清理。
              恢复备份前会校验文件 SHA-256 与数据库完整性，校验通过后自动再备份一份当前数据（恢复前备份）并回滚到所选时间点。
            </div>
          </div>
          {loading ? (
            <div className="empty">
              <span className="spinner" /> 正在读取备份…
            </div>
          ) : backups.length === 0 ? (
            <div className="empty">还没有备份记录。点击「立即备份」创建第一份备份。</div>
          ) : (
            <div className="col" style={{ gap: 6, maxHeight: 360, overflow: 'auto' }}>
              {backups.map((b) => (
                <div key={b.id} className="row row--between row--wrap" style={{ padding: '8px 6px', borderBottom: '1px solid var(--c-line)' }}>
                  <div className="grow">
                    <div className="row row--wrap">
                      <b>{formatDateTime(b.createdAt)}</b>
                      <span className="badge badge--gray">{BACKUP_REASON_LABEL[b.reason] ?? b.reason}</span>
                      <span className="chip">{formatBytes(b.size)}</span>
                    </div>
                    <div className="faint small" style={{ wordBreak: 'break-all' }}>
                      {b.path}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => setConfirmRestore(b)}
                    disabled={busy !== null}
                  >
                    恢复到此备份
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <div className="section-head">
          <h2 className="section-title">隐私与安全</h2>
        </div>
        <div className="col" style={{ gap: 8 }}>
          <div className="row row--top">
            <span className="badge badge--mint">本地优先</span>
            <span className="muted small">教材原件、解析结果、练习与错题数据全部存本机；只有在你配置并启用云端模型时，必要的文本片段才会发送给所选模型服务。</span>
          </div>
          <div className="row row--top">
            <span className="badge badge--lilac">密钥加密</span>
            <span className="muted small">
              API Key 使用 Windows DPAPI 加密保存（当前状态：{info?.encryptionAvailable ? '可用' : '不可用'}），日志不会记录密钥与题目原文。
            </span>
          </div>
          <div className="row row--top">
            <span className="badge badge--sun">作业照片</span>
            <span className="muted small">作业照片默认只保存在本机，“作业照片”页可单独授权云端模型分析识别文字（不发送照片）；每个批次都支持导出 JSON 与删除照片及分析数据。</span>
          </div>
          <div className="row row--top">
            <span className="badge badge--gray">语音与隐私</span>
            <span className="muted small">不开启摄像头，不做后台语音监听或语音唤醒；朗读与按住说话均需学生主动点击/按住按钮，按住说话只在按住期间占用麦克风，松开即结束。</span>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 22 }}>
        <div className="section-head">
          <h2 className="section-title">语音与朗读</h2>
        </div>
        <div className="col" style={{ gap: 12 }}>
          <label className="hw-switch">
            <input type="checkbox" checked={ttsOn} onChange={(e) => void toggleVoiceSetting('tts_enabled', e.target.checked)} />
            <span className="hw-switch__track" aria-hidden="true" />
            <span className="hw-switch__label">
              {ttsOn ? '已开启语音朗读（Windows 本地语音，不自动播放）' : '已关闭语音朗读'}
            </span>
          </label>
          <label className="hw-switch">
            <input type="checkbox" checked={voiceOn} onChange={(e) => void toggleVoiceSetting('voice_enabled', e.target.checked)} />
            <span className="hw-switch__track" aria-hidden="true" />
            <span className="hw-switch__label">
              {voiceOn ? '已开启按住说话（仅按住按钮时使用麦克风，失败自动改用键盘）' : '已关闭按住说话（仅键盘或点选作答）'}
            </span>
          </label>
          <p className="muted small" style={{ margin: 0, lineHeight: 1.65 }}>
            语音识别依赖 Windows 系统自带的中文语音识别组件；若系统未安装或没有可用麦克风，按住说话会给出提示并回退到键盘输入，不影响正常答题。
          </p>
        </div>
      </div>

      {confirmRestore ? (
        <div className="modal-mask" onClick={() => (busy ? undefined : setConfirmRestore(null))}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">恢复到这个备份？</h3>
            <p className="muted" style={{ lineHeight: 1.7, marginBottom: 16 }}>
              将把教材分析、练习记录、错题本、复习计划、学习报告与设置等学习数据恢复到{' '}
              <b>{formatDateTime(confirmRestore.createdAt)}</b> 的状态。恢复前会自动备份当前数据（恢复前备份），之后仍可再切回；
              教材原始文件与作业照片文件不会被删除。恢复完成后应用会自动重新加载并回到学习端首页。
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setConfirmRestore(null)} disabled={busy !== null}>
                取消
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void restoreBackup()} disabled={busy !== null}>
                {busy === 'restore' ? <span className="spinner spinner--light" /> : null}
                确认恢复
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}