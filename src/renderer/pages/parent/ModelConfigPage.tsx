import { useEffect, useState, type FormEvent } from 'react'
import type { ModelConfigDTO, ModelConfigInput, ModelTestResult } from '@shared/types'
import { MODEL_PROVIDER_PRESETS } from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useAppStore } from '../../stores/useAppStore'
import { formatDateTime } from '../../utils/format'

interface FormState {
  id?: string
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  textModel: string
  visionModel: string
  timeoutMs: string
  temperature: string
  maxRetries: string
  supportsJsonMode: boolean
  enabled: boolean
  isDefault: boolean
  hasSavedKey: boolean
}

function emptyForm(): FormState {
  const preset = MODEL_PROVIDER_PRESETS[0]
  return {
    name: '',
    provider: preset.id,
    baseUrl: preset.baseUrl,
    apiKey: '',
    textModel: preset.defaultModel,
    visionModel: preset.visionModel,
    timeoutMs: '30000',
    temperature: '0.3',
    maxRetries: '2',
    supportsJsonMode: true,
    enabled: true,
    isDefault: false,
    hasSavedKey: false
  }
}

export function ModelConfigPage(): React.ReactElement {
  const showToast = useAppStore((s) => s.showToast)
  const refreshBoot = useAppStore((s) => s.boot)
  const [list, setList] = useState<ModelConfigDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [form, setForm] = useState<FormState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({})
  const [pendingDelete, setPendingDelete] = useState<ModelConfigDTO | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = async (): Promise<void> => {
    try {
      const rows = await api.modelList()
      setList(rows)
    } catch (err) {
      showToast(errorMessage(err, '读取模型配置失败'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openCreate = (): void => {
    setForm(emptyForm())
    setFormError(null)
  }

  const openEdit = (m: ModelConfigDTO): void => {
    setForm({
      id: m.id,
      name: m.name,
      provider: m.provider,
      baseUrl: m.baseUrl,
      apiKey: '',
      textModel: m.textModel,
      visionModel: m.visionModel ?? '',
      timeoutMs: String(m.timeoutMs),
      temperature: String(m.temperature),
      maxRetries: String(m.maxRetries),
      supportsJsonMode: m.supportsJsonMode,
      enabled: m.enabled,
      isDefault: m.isDefault,
      hasSavedKey: m.hasApiKey
    })
    setFormError(null)
  }

  const updateForm = (patch: Partial<FormState>): void => {
    setForm((prev) => (prev ? { ...prev, ...patch } : prev))
  }

  const onProviderChange = (providerId: string): void => {
    if (!form) return
    const preset = MODEL_PROVIDER_PRESETS.find((p) => p.id === providerId)
    if (!preset) {
      updateForm({ provider: providerId })
      return
    }
    if (form.id) {
      updateForm({ provider: providerId })
      return
    }
    updateForm({
      provider: providerId,
      baseUrl: preset.baseUrl || form.baseUrl,
      textModel: preset.defaultModel || form.textModel,
      visionModel: preset.visionModel ?? ''
    })
  }

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!form || saving) return
    setFormError(null)
    if (!form.name.trim()) return setFormError('请填写配置名称，例如「DeepSeek 主力模型」')
    if (!form.baseUrl.trim()) return setFormError('请填写模型服务地址（Base URL）')
    if (!form.textModel.trim()) return setFormError('请填写文本模型名称')

    const input: ModelConfigInput = {
      id: form.id,
      name: form.name.trim(),
      provider: form.provider,
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim() ? form.apiKey.trim() : undefined,
      textModel: form.textModel.trim(),
      visionModel: form.visionModel.trim() ? form.visionModel.trim() : null,
      supportsJsonMode: form.supportsJsonMode,
      timeoutMs: Math.max(3000, Math.min(180000, Number(form.timeoutMs) || 30000)),
      maxRetries: Math.max(0, Math.min(5, Number(form.maxRetries) || 0)),
      temperature: Math.max(0, Math.min(2, Number(form.temperature) || 0)),
      enabled: form.enabled,
      isDefault: form.isDefault
    }
    setSaving(true)
    try {
      await api.modelSave(input)
      showToast('模型配置已保存（API Key 已用 Windows DPAPI 加密）', 'success')
      setForm(null)
      await load()
      void refreshBoot()
    } catch (err) {
      setFormError(errorMessage(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async (m: ModelConfigDTO): Promise<void> => {
    if (testingId) return
    setTestingId(m.id)
    try {
      const res = await api.modelTest(m.id)
      setTestResults((prev) => ({ ...prev, [m.id]: res }))
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [m.id]: { ok: false, latencyMs: 0, message: errorMessage(err, '测试失败') }
      }))
    } finally {
      setTestingId(null)
    }
  }

  const handleSetDefault = async (m: ModelConfigDTO): Promise<void> => {
    try {
      await api.modelSetDefault(m.id)
      showToast(`已将「${m.name}」设为默认模型`, 'success')
      await load()
      void refreshBoot()
    } catch (err) {
      showToast(errorMessage(err, '设置默认失败'), 'error')
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (!pendingDelete || deleting) return
    setDeleting(true)
    try {
      await api.modelDelete(pendingDelete.id)
      showToast('模型配置已删除', 'success')
      setPendingDelete(null)
      await load()
      void refreshBoot()
    } catch (err) {
      showToast(errorMessage(err, '删除失败'), 'error')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div>
      <div className="section-head">
        <div>
          <h1 className="page-title">模型配置</h1>
          <p className="page-desc">
            模型为可选能力。不配置也能使用本地规则分析教材；配置后可用于 AI 辅助提取知识点，后续阶段用于出题、批改与作业识别。
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={openCreate}>
          ＋ 新增配置
        </button>
      </div>

      <div className="alert" style={{ marginBottom: 18 }}>
        <div>
          <b>安全说明：</b>API Key 使用 Windows DPAPI 加密后保存在本机数据库，仅主进程可解密，界面与日志都不会显示明文。当前统一走 OpenAI 兼容接口，支持
          DeepSeek、通义千问、OpenAI、本地 Ollama 等。模型不可用或超时时，应用会自动降级到本地规则/模板，不会崩溃。
        </div>
      </div>

      {form ? (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="section-head">
            <h2 className="section-title">{form.id ? '编辑模型配置' : '新增模型配置'}</h2>
            <button type="button" className="btn btn--sm" onClick={() => setForm(null)} disabled={saving}>
              收起
            </button>
          </div>
          <form onSubmit={submit} className="col" style={{ gap: 16 }}>
            <div className="form-grid">
              <div className="field">
                <label className="label" htmlFor="mc-name">
                  配置名称
                </label>
                <input
                  id="mc-name"
                  className="input"
                  value={form.name}
                  onChange={(e) => updateForm({ name: e.target.value })}
                  placeholder="例如：DeepSeek 主力模型"
                  maxLength={60}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-provider">
                  服务商
                </label>
                <select
                  id="mc-provider"
                  className="select"
                  value={form.provider}
                  onChange={(e) => onProviderChange(e.target.value)}
                >
                  {MODEL_PROVIDER_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field span-2">
                <label className="label" htmlFor="mc-base-url">
                  Base URL（OpenAI 兼容接口，需以 http:// 或 https:// 开头）
                </label>
                <input
                  id="mc-base-url"
                  className="input"
                  value={form.baseUrl}
                  onChange={(e) => updateForm({ baseUrl: e.target.value })}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>
              <div className="field span-2">
                <label className="label" htmlFor="mc-key">
                  API Key
                </label>
                <input
                  id="mc-key"
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={form.apiKey}
                  onChange={(e) => updateForm({ apiKey: e.target.value })}
                  placeholder={
                    form.hasSavedKey
                      ? '已保存密钥（DPAPI 加密）。留空表示不修改，输入新值则覆盖'
                      : '输入 API Key（本地 Ollama 可留空）'
                  }
                />
                <span className="hint">保存后密钥不可回显；删除配置或清空密钥请重新填写空值并保存时选择清除。</span>
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-text-model">
                  文本模型
                </label>
                <input
                  id="mc-text-model"
                  className="input"
                  value={form.textModel}
                  onChange={(e) => updateForm({ textModel: e.target.value })}
                  placeholder="deepseek-chat / qwen-plus / qwen2.5:7b"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-vision-model">
                  视觉模型（可选，用于作业照片识别）
                </label>
                <input
                  id="mc-vision-model"
                  className="input"
                  value={form.visionModel}
                  onChange={(e) => updateForm({ visionModel: e.target.value })}
                  placeholder="留空表示暂不启用视觉识别"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-timeout">
                  超时时间（毫秒）
                </label>
                <input
                  id="mc-timeout"
                  className="input"
                  type="number"
                  min={3000}
                  max={180000}
                  step={1000}
                  value={form.timeoutMs}
                  onChange={(e) => updateForm({ timeoutMs: e.target.value })}
                />
                <span className="hint">超时后自动重试，多次失败会降级到本地规则并提示</span>
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-temp">
                  温度（0~2）
                </label>
                <input
                  id="mc-temp"
                  className="input"
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={form.temperature}
                  onChange={(e) => updateForm({ temperature: e.target.value })}
                />
                <span className="hint">出题/解析建议 0.1~0.4，越低越稳定</span>
              </div>
              <div className="field">
                <label className="label" htmlFor="mc-retries">
                  失败重试次数（0~5）
                </label>
                <input
                  id="mc-retries"
                  className="input"
                  type="number"
                  min={0}
                  max={5}
                  step={1}
                  value={form.maxRetries}
                  onChange={(e) => updateForm({ maxRetries: e.target.value })}
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.supportsJsonMode}
                    onChange={(e) => updateForm({ supportsJsonMode: e.target.checked })}
                  />
                  服务支持 JSON 模式（response_format）
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => updateForm({ enabled: e.target.checked })}
                  />
                  启用此配置
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.isDefault}
                    onChange={(e) => updateForm({ isDefault: e.target.checked })}
                  />
                  设为默认模型
                </label>
              </div>
            </div>
            {formError ? <div className="alert alert--error">{formError}</div> : null}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setForm(null)} disabled={saving}>
                取消
              </button>
              <button type="submit" className="btn btn--primary" disabled={saving}>
                {saving ? <span className="spinner spinner--light" /> : null}
                保存配置
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {loading ? (
        <div className="empty">
          <span className="spinner" /> 正在读取模型配置…
        </div>
      ) : list.length === 0 ? (
        <div className="empty">
          还没有模型配置。当前使用本地规则分析教材即可；如需 AI 辅助，点击右上角「新增配置」。
        </div>
      ) : (
        <div className="model-grid">
          {list.map((m) => {
            const result = testResults[m.id]
            return (
              <div key={m.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row row--between row--top">
                  <div className="grow">
                    <div style={{ fontWeight: 800, fontSize: 17 }}>{m.name}</div>
                    <div className="faint small">
                      {MODEL_PROVIDER_PRESETS.find((p) => p.id === m.provider)?.name ?? m.provider} · {m.textModel}
                    </div>
                  </div>
                  <div className="row row--wrap" style={{ gap: 6 }}>
                    {m.isDefault && m.enabled ? <span className="badge badge--mint">默认</span> : null}
                    {!m.enabled ? <span className="badge badge--gray">已停用</span> : null}
                    <span className={`badge ${m.hasApiKey ? 'badge--lilac' : 'badge--gray'}`}>
                      {m.hasApiKey ? `密钥已加密 ${m.keyHint ?? ''}` : '未设置密钥'}
                    </span>
                  </div>
                </div>
                <div className="col" style={{ gap: 4 }}>
                  <div className="kv">
                    <span>接口地址</span>
                    <b style={{ wordBreak: 'break-all' }}>{m.baseUrl}</b>
                  </div>
                  {m.visionModel ? (
                    <div className="kv">
                      <span>视觉模型</span>
                      <b>{m.visionModel}</b>
                    </div>
                  ) : null}
                  <div className="kv">
                    <span>超时 / 重试 / 温度</span>
                    <b>
                      {Math.round(m.timeoutMs / 1000)}s · {m.maxRetries} 次 · {m.temperature}
                    </b>
                  </div>
                  <div className="kv">
                    <span>更新时间</span>
                    <b>{formatDateTime(m.updatedAt)}</b>
                  </div>
                </div>
                {result ? (
                  <div className={`alert ${result.ok ? 'alert--mint' : 'alert--error'}`} style={{ padding: '8px 12px', fontSize: 13 }}>
                    {result.ok
                      ? `连接成功（${result.latencyMs} ms），模型回复：${result.reply || '正常'}`
                      : `连接失败：${result.message}`}
                  </div>
                ) : null}
                <div className="row row--wrap">
                  <button
                    type="button"
                    className="btn btn--sm btn--primary"
                    disabled={testingId === m.id}
                    onClick={() => void handleTest(m)}
                  >
                    {testingId === m.id ? <span className="spinner spinner--light" /> : null}
                    测试连接
                  </button>
                  {!m.isDefault && m.enabled ? (
                    <button type="button" className="btn btn--sm" onClick={() => void handleSetDefault(m)}>
                      设为默认
                    </button>
                  ) : null}
                  <button type="button" className="btn btn--sm" onClick={() => openEdit(m)}>
                    编辑
                  </button>
                  <button type="button" className="btn btn--sm btn--danger" onClick={() => setPendingDelete(m)}>
                    删除
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <ConfirmDialog
        open={!!pendingDelete}
        title="删除模型配置"
        message={pendingDelete ? `确定删除「${pendingDelete.name}」吗？已保存的 API Key 会一并删除。` : ''}
        confirmText="删除"
        danger
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => {
          if (!deleting) setPendingDelete(null)
        }}
      />
    </div>
  )
}