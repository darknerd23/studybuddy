import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import type {
  JobDTO,
  TextbookGenDepth,
  TextbookGenMode,
  TextbookOutlineDTO,
  TextbookSummary
} from '@shared/types'
import { TEXTBOOK_EDITIONS } from '@shared/types'
import type { EduStage, Subject } from '@shared/enums'
import {
  EDU_STAGES,
  EDU_STAGE_LABEL,
  EDU_STAGE_MAX_GRADE,
  FILE_TYPE_LABEL,
  SUBJECTS,
  gradeLabelOf,
  normalizeStage,
  subjectLabel
} from '@shared/enums'
import { api, errorMessage } from '../../api/client'
import { QButton } from '../../components/QButton'
import { useAppStore } from '../../stores/useAppStore'
import { useTextbookStore } from '../../stores/useTextbookStore'
import { formatBytes, formatDateTime } from '../../utils/format'

function latestJobOf(jobs: Record<string, JobDTO>, textbookId: string): JobDTO | undefined {
  let latest: JobDTO | undefined
  for (const job of Object.values(jobs)) {
    if (job.type !== 'parse_textbook' && job.type !== 'expand_textbook') continue
    if (job.textbookId !== textbookId) continue
    if (!latest || job.updatedAt > latest.updatedAt) latest = job
  }
  return latest
}

export function TextbooksPage(): React.ReactElement {
  const navigate = useNavigate()
  const items = useTextbookStore((s) => s.items)
  const loading = useTextbookStore((s) => s.loading)
  const importing = useTextbookStore((s) => s.importing)
  const jobs = useTextbookStore((s) => s.jobs)
  const lastImport = useTextbookStore((s) => s.lastImport)
  const load = useTextbookStore((s) => s.load)
  const seedJobs = useTextbookStore((s) => s.seedJobs)
  const importByPicker = useTextbookStore((s) => s.importByPicker)
  const importPaths = useTextbookStore((s) => s.importPaths)
  const restore = useTextbookStore((s) => s.restore)
  const purge = useTextbookStore((s) => s.purge)
  const reparse = useTextbookStore((s) => s.reparse)
  const showToast = useAppStore((s) => s.showToast)
  const [dragActive, setDragActive] = useState(false)

  // 智能生成教材：按教材版本 / 按我的需求 → 生成大纲 → 写入教材库
  const [genOpen, setGenOpen] = useState(false)
  const [genMode, setGenMode] = useState<TextbookGenMode>('edition')
  const [genStage, setGenStage] = useState<EduStage>('primary')
  const [genGrade, setGenGrade] = useState(2)
  const [genSubject, setGenSubject] = useState<string>('math')
  const [genSubjectInput, setGenSubjectInput] = useState('')
  const [genEdition, setGenEdition] = useState<string>(TEXTBOOK_EDITIONS[0])
  const [genVolume, setGenVolume] = useState<'upper' | 'lower'>('upper')
  const [genChapters, setGenChapters] = useState(8)
  const [genRequirement, setGenRequirement] = useState('')
  const [genWeeks, setGenWeeks] = useState(0)
  const [genDepth, setGenDepth] = useState<TextbookGenDepth>('standard')
  const [genRefId, setGenRefId] = useState('')
  const [outline, setOutline] = useState<TextbookOutlineDTO | null>(null)
  const [genBusy, setGenBusy] = useState<'outline' | 'create' | null>(null)

  // 导入时手动归属学段/年级/科目（默认按文件名自动识别）
  const [importStage, setImportStage] = useState<'' | EduStage>('')
  const [importGrade, setImportGrade] = useState(0)
  const [importSubject, setImportSubject] = useState('')

  useEffect(() => {
    void load()
    void seedJobs()
  }, [load, seedJobs])

  // 解析/生成任务完成后刷新教材列表，让状态从「生成中」变成「已解析」
  const jobsRef = useRef(jobs)
  useEffect(() => {
    const prev = jobsRef.current
    jobsRef.current = jobs
    for (const job of Object.values(jobs)) {
      const before = prev[job.id]
      if (!before) continue
      if (before.status === job.status) continue
      if (job.status === 'done' || job.status === 'failed') void load()
    }
  }, [jobs, load])

  const openGenerate = (): void => {
    setOutline(null)
    setGenBusy(null)
    setGenOpen(true)
  }

  // 生成时真正提交的科目：自定义时用输入框内容
  const effectiveSubject = (): string =>
    genSubject === '__custom__' ? genSubjectInput.trim() : genSubject

  const genPayload = (): import('@shared/types').TextbookGenInput => {
    const stage = genStage
    const grade = Math.min(Math.max(1, genGrade), EDU_STAGE_MAX_GRADE[stage])
    const base = {
      mode: genMode,
      stage,
      grade,
      subject: effectiveSubject(),
      chapterCount: genChapters,
      depth: genDepth,
      weeks: genWeeks > 0 ? genWeeks : undefined,
      referenceTextbookId: genRefId || undefined
    }
    return genMode === 'custom'
      ? { ...base, requirement: genRequirement.trim() }
      : { ...base, edition: genEdition, volume: genVolume }
  }

  const buildOutline = async (): Promise<void> => {
    if (genBusy) return
    if (genMode === 'custom' && !genRequirement.trim()) {
      showToast('先写一句你想学什么，再生成大纲', 'info')
      return
    }
    if (genMode === 'custom' && !effectiveSubject()) {
      showToast('请先填写科目（可以自己输入，例如「操作系统」）', 'info')
      return
    }
    setGenBusy('outline')
    try {
      const result = await api.textbookAiOutline(genPayload())
      setOutline(result)
      if (result.warnings.length > 0) showToast(result.warnings[0], 'info')
    } catch (err) {
      showToast(errorMessage(err, '生成大纲失败'), 'error')
    } finally {
      setGenBusy(null)
    }
  }

  const createGenerated = async (): Promise<void> => {
    if (!outline || genBusy) return
    setGenBusy('create')
    try {
      await api.textbookAiCreate({
        ...genPayload(),
        outline: { title: outline.title, summary: outline.summary, chapters: outline.chapters }
      })
      showToast('教材已加入教材库，正在后台编写每单元的详细讲解…', 'success')
      setGenOpen(false)
      setOutline(null)
      await load()
      await seedJobs()
    } catch (err) {
      showToast(errorMessage(err, '写入教材库失败'), 'error')
    } finally {
      setGenBusy(null)
    }
  }

  // 导入时的归属参数：三项都空则完全交给自动识别
  const importMeta = (): { stage?: string; grade?: number; subject?: string } | undefined => {
    const meta: { stage?: string; grade?: number; subject?: string } = {}
    if (importStage) meta.stage = importStage
    if (importGrade > 0) meta.grade = importGrade
    if (importSubject.trim()) meta.subject = importSubject.trim()
    return Object.keys(meta).length > 0 ? meta : undefined
  }

  const active = useMemo(() => items.filter((t) => !t.deletedAt), [items])
  const deleted = useMemo(() => items.filter((t) => !!t.deletedAt), [items])

  const handlePick = async (): Promise<void> => {
    const res = await importByPicker()
    if (res) {
      if (res.imported.length > 0) showToast(`成功导入 ${res.imported.length} 本教材，正在解析`, 'success')
      else if (res.duplicates.length > 0) showToast('这些教材已经在库中，没有重复导入', 'info')
      else if (res.failed.length > 0) showToast(`导入失败：${res.failed[0].error}`, 'error')
    }
  }

  const onDrop = async (e: DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault()
    setDragActive(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    let paths: string[] = []
    try {
      paths = files.map((f) => api.getPathForFile(f)).filter((p) => !!p)
    } catch {
      paths = []
    }
    if (paths.length === 0) {
      showToast('没有读取到文件路径，请点击「上传教材」按钮选择文件', 'error')
      return
    }
    const res = await importPaths(paths, importMeta())
    if (res) {
      if (res.imported.length > 0) showToast(`成功导入 ${res.imported.length} 本教材，正在解析`, 'success')
      else if (res.duplicates.length > 0) showToast('这些教材已经在库中，没有重复导入', 'info')
    }
  }

  const renderStatus = (tb: TextbookSummary): React.ReactElement => {
    const job = latestJobOf(jobs, tb.id)
    if (tb.parseStatus === 'done') return <span className="badge badge--mint">已解析</span>
    if (tb.parseStatus === 'failed') return <span className="badge badge--coral">解析失败</span>
    if (job?.status === 'paused') return <span className="badge badge--sun">已暂停</span>
    if (tb.parseStatus === 'parsing' || job?.status === 'running') {
      const percent = Math.round((job?.progress ?? 0.05) * 100)
      const label = job?.type === 'expand_textbook' ? '生成讲解中' : '解析中'
      return (
        <span className="badge">
          {label} {percent}%
        </span>
      )
    }
    return <span className="badge badge--sun">排队中</span>
  }

  return (
    <div>
      <div className="section-head">
        <div>
          <h1 className="page-title">教材库</h1>
          <p className="page-desc">
            支持 PDF、Word(.docx)、PPT(.pptx)、EPUB、图片（PNG/JPG/WebP/BMP）。同一文件重复上传会自动去重，解析结果可随时恢复历史版本。
            也可以按年级、科目、教材版本让 AI 直接生成教学大纲与详细讲解内容。
          </p>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <button type="button" className="btn" onClick={openGenerate}>
            ✦ 智能生成教材
          </button>
          <QButton variant="sun" size="md" onClick={() => void handlePick()} disabled={importing}>
            {importing ? '正在导入…' : '＋ 上传教材'}
          </QButton>
        </div>
      </div>

      <div
        className={`dropzone ${dragActive ? 'dropzone--active' : ''}`}
        style={{ marginBottom: 20 }}
        onClick={() => void handlePick()}
        onDragOver={(e) => {
          e.preventDefault()
          setDragActive(true)
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => void onDrop(e)}
      >
        <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4 }}>
          {dragActive ? '松开鼠标，开始导入教材' : '把教材文件拖到这里，或点击选择文件'}
        </div>
        <div className="faint small">
          教材原件保存在本机数据目录；解析出的章节、知识点与原文出处会存进学习记忆库。扫描件 PDF 请导出为图片后上传。
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20, padding: '12px 16px' }}>
        <div className="row row--wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
          <div className="grow" style={{ minWidth: 200 }}>
            <div style={{ fontWeight: 800, marginBottom: 2 }}>上传后归属（可选）</div>
            <div className="faint small">
              不选就按文件名自动识别；教材是大学、研究生或成人自学内容时，建议在这里指定，出题难度才准。
            </div>
          </div>
          <label className="field" style={{ width: 116 }}>
            <span className="label">学段</span>
            <select
              className="select"
              value={importStage}
              onChange={(e) => {
                const v = e.target.value as '' | EduStage
                setImportStage(v)
                setImportGrade(0)
              }}
            >
              <option value="">自动识别</option>
              {EDU_STAGES.map((s) => (
                <option key={s} value={s}>
                  {EDU_STAGE_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="field" style={{ width: 116 }}>
            <span className="label">年级</span>
            <select
              className="select"
              value={importGrade}
              onChange={(e) => setImportGrade(Number(e.target.value))}
              disabled={!importStage}
            >
              <option value={0}>{importStage ? '按文件猜' : '先选学段'}</option>
              {importStage
                ? Array.from({ length: EDU_STAGE_MAX_GRADE[importStage] }, (_, i) => i + 1).map((g) => (
                    <option key={g} value={g}>
                      {gradeLabelOf(importStage, g)}
                    </option>
                  ))
                : null}
            </select>
          </label>
          <label className="field" style={{ width: 190 }}>
            <span className="label">科目</span>
            <input
              className="input"
              value={importSubject}
              onChange={(e) => setImportSubject(e.target.value)}
              placeholder="如：高等数学"
              maxLength={30}
            />
          </label>
        </div>
      </div>

      {lastImport && (lastImport.failed.length > 0 || lastImport.duplicates.length > 0) ? (
        <div className="alert alert--warn" style={{ marginBottom: 18 }}>
          <div>
            {lastImport.imported.length > 0 ? `本次导入成功 ${lastImport.imported.length} 本；` : ''}
            {lastImport.duplicates.length > 0 ? `重复跳过 ${lastImport.duplicates.length} 本（${lastImport.duplicates.map((d) => d.title).join('、')}）；` : ''}
            {lastImport.failed.length > 0 ? (
              <>
                <b>导入失败：</b>
                {lastImport.failed.map((f) => (
                  <span key={f.path}>
                    {f.path.split(/[\\/]/).pop()}（{f.error}）
                  </span>
                ))}
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="section-head" style={{ marginTop: 8 }}>
        <h2 className="section-title">我的教材（{active.length}）</h2>
      </div>

      {loading && active.length === 0 ? (
        <div className="empty">
          <span className="spinner" /> 正在加载教材列表…
        </div>
      ) : active.length === 0 ? (
        <div className="empty">还没有教材。点击上方「上传教材」或把文件拖进来吧。</div>
      ) : (
        <div className="tb-grid">
          {active.map((tb) => {
            const job = latestJobOf(jobs, tb.id)
            const showProgress = tb.parseStatus === 'pending' || tb.parseStatus === 'parsing'
            return (
              <div key={tb.id} className="tb-card" onClick={() => navigate(`/parent/textbooks/${tb.id}`)}>
                <div className="row row--between row--top" style={{ gap: 8 }}>
                  <div className="tb-card__title grow">{tb.title}</div>
                  {renderStatus(tb)}
                </div>
                <div className="tb-card__meta">
                  <span className="badge badge--lilac">{subjectLabel(tb.subject)}</span>
                  <span className="badge badge--gray">
                    {EDU_STAGE_LABEL[normalizeStage(tb.stage)]}·{gradeLabelOf(tb.stage, tb.grade)}
                  </span>
                  <span className="chip">{FILE_TYPE_LABEL[tb.fileType] ?? tb.fileType}</span>
                  <span className="chip">{formatBytes(tb.fileSize)}</span>
                </div>
                {tb.parseStatus === 'done' ? (
                  <div className="small muted">
                    {tb.pageCount} 页 · {tb.chapterCount} 章 · {tb.kpCount} 个知识点 · 版本 v{tb.currentVersion}
                  </div>
                ) : null}
                {showProgress ? (
                  <div>
                    <div className="progress">
                      <div
                        className="progress__bar"
                        style={{ width: `${Math.max(4, Math.round((job?.progress ?? 0.03) * 100))}%` }}
                      />
                    </div>
                    <div className="faint small" style={{ marginTop: 4 }}>
                      {job?.progressText ?? '等待解析…'}
                    </div>
                  </div>
                ) : null}
                {tb.parseStatus === 'failed' ? (
                  <div>
                    <div className="alert alert--error" style={{ padding: '8px 12px', fontSize: 13 }}>
                      {tb.parseError ?? '解析失败，请重试'}
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn--sm btn--primary"
                        onClick={(e) => {
                          e.stopPropagation()
                          void reparse(tb.id).catch(() => undefined)
                        }}
                      >
                        重新解析
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="faint small">更新于 {formatDateTime(tb.updatedAt)}</div>
              </div>
            )
          })}
        </div>
      )}

      {deleted.length > 0 ? (
        <div className="card" style={{ marginTop: 26 }}>
          <div className="section-head">
            <h2 className="section-title">回收站（{deleted.length}）</h2>
            <span className="faint small">删除后先进入回收站，可随时恢复；确认不要了再永久删除</span>
          </div>
          <div className="col" style={{ gap: 8 }}>
            {deleted.map((tb) => (
              <div key={tb.id} className="row row--between" style={{ padding: '8px 4px' }}>
                <div className="grow">
                  <div style={{ fontWeight: 700 }}>{tb.title}</div>
                  <div className="faint small">删除于 {formatDateTime(tb.deletedAt)}</div>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => void restore(tb.id).catch(() => undefined)}
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm btn--danger"
                    onClick={() => {
                      const ok = window.confirm(
                        `确定永久删除《${tb.title}》吗？\n教材、知识点、题目和相关错题都会被清掉，无法恢复；学生已有的答题成绩会保留。`
                      )
                      if (ok) void purge(tb.id).catch(() => undefined)
                    }}
                  >
                    永久删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {genOpen ? (
        <div className="modal-mask" onClick={() => (genBusy ? undefined : setGenOpen(false))}>
          <div className="modal modal--wide" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="modal-close"
              onClick={() => setGenOpen(false)}
              disabled={!!genBusy}
              aria-label="关闭"
            >
              ×
            </button>
            <h3 className="modal-title">智能生成教材</h3>
            <p className="muted small" style={{ marginBottom: 14, lineHeight: 1.7 }}>
              两种用法：①按国内教材版本生成（选学段、年级、科目、版本、册次）；
              ②按你自己的学习需求生成（写清想学什么、几周内学完、要多深）。
              确认大纲后写入教材库，再逐单元补充详细讲解，之后就能像上传的教材一样出题和练习。
            </p>

            <div className="row" style={{ gap: 8, marginBottom: 14 }}>
              <button
                type="button"
                className={`btn btn--sm ${genMode === 'edition' ? 'btn--primary' : ''}`}
                onClick={() => {
                  setGenMode('edition')
                  setOutline(null)
                }}
                disabled={!!genBusy}
              >
                按教材版本
              </button>
              <button
                type="button"
                className={`btn btn--sm ${genMode === 'custom' ? 'btn--primary' : ''}`}
                onClick={() => {
                  setGenMode('custom')
                  setOutline(null)
                }}
                disabled={!!genBusy}
              >
                按我的需求
              </button>
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="label">学段</span>
                <select
                  className="select"
                  value={genStage}
                  onChange={(e) => {
                    const s = e.target.value as EduStage
                    setGenStage(s)
                    setGenGrade((g) => Math.min(g, EDU_STAGE_MAX_GRADE[s]))
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  {EDU_STAGES.map((s) => (
                    <option key={s} value={s}>
                      {EDU_STAGE_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">年级</span>
                <select
                  className="select"
                  value={genGrade}
                  onChange={(e) => {
                    setGenGrade(Number(e.target.value))
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  {Array.from({ length: EDU_STAGE_MAX_GRADE[genStage] }, (_, i) => i + 1).map((g) => (
                    <option key={g} value={g}>
                      {gradeLabelOf(genStage, g)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">科目</span>
                <select
                  className="select"
                  value={genSubject}
                  onChange={(e) => {
                    setGenSubject(e.target.value)
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  {SUBJECTS.map((s) => (
                    <option key={s} value={s}>
                      {subjectLabel(s)}
                    </option>
                  ))}
                  <option value="__custom__">自己输入…</option>
                </select>
              </label>
              {genSubject === '__custom__' ? (
                <label className="field">
                  <span className="label">科目名称</span>
                  <input
                    className="input"
                    value={genSubjectInput}
                    onChange={(e) => {
                      setGenSubjectInput(e.target.value)
                      setOutline(null)
                    }}
                    placeholder="例如：操作系统、微观经济学、细胞生物学"
                    maxLength={30}
                    disabled={!!genBusy}
                  />
                </label>
              ) : null}
              {genMode === 'edition' ? (
                <>
                  <label className="field">
                    <span className="label">教材版本</span>
                    <select
                      className="select"
                      value={genEdition}
                      onChange={(e) => {
                        setGenEdition(e.target.value)
                        setOutline(null)
                      }}
                      disabled={!!genBusy}
                    >
                      {TEXTBOOK_EDITIONS.map((ed) => (
                        <option key={ed} value={ed}>
                          {ed}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">册次</span>
                    <select
                      className="select"
                      value={genVolume}
                      onChange={(e) => {
                        setGenVolume(e.target.value as 'upper' | 'lower')
                        setOutline(null)
                      }}
                      disabled={!!genBusy}
                    >
                      <option value="upper">上册</option>
                      <option value="lower">下册</option>
                    </select>
                  </label>
                </>
              ) : null}
              <label className="field">
                <span className="label">单元数量</span>
                <select
                  className="select"
                  value={genChapters}
                  onChange={(e) => {
                    setGenChapters(Number(e.target.value))
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  {[6, 8, 10, 12, 16, 20].map((n) => (
                    <option key={n} value={n}>
                      {n} 个单元
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">讲解深度</span>
                <select
                  className="select"
                  value={genDepth}
                  onChange={(e) => {
                    setGenDepth(e.target.value as TextbookGenDepth)
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  <option value="outline">只出大纲（最快）</option>
                  <option value="standard">标准讲解</option>
                  <option value="deep">精讲（含变式与易错反例）</option>
                </select>
              </label>
              <label className="field">
                <span className="label">计划学完</span>
                <select
                  className="select"
                  value={genWeeks}
                  onChange={(e) => {
                    setGenWeeks(Number(e.target.value))
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  <option value={0}>不限时间</option>
                  {[2, 4, 6, 8, 12, 16, 24].map((w) => (
                    <option key={w} value={w}>
                      {w} 周内
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">参照已有教材的结构</span>
                <select
                  className="select"
                  value={genRefId}
                  onChange={(e) => {
                    setGenRefId(e.target.value)
                    setOutline(null)
                  }}
                  disabled={!!genBusy}
                >
                  <option value="">不参照</option>
                  {active.map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      {tb.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {genMode === 'custom' ? (
              <label className="field" style={{ marginTop: 12 }}>
                <span className="label">我想学什么（越具体越好）</span>
                <textarea
                  className="textarea"
                  rows={4}
                  value={genRequirement}
                  onChange={(e) => {
                    setGenRequirement(e.target.value)
                    setOutline(null)
                  }}
                  placeholder="例如：我是大二学生，学过 C 语言，想用 6 周搞定操作系统里的进程与线程、调度、同步互斥，能看懂 PV 操作题；重点练考试常考的调度算法计算。"
                  maxLength={800}
                  disabled={!!genBusy}
                />
                <span className="faint small">{genRequirement.length}/800 字 · 写清起点、目标、时间与重点，生成的大纲更贴合</span>
              </label>
            ) : null}

            {outline ? (
              <div className="scope-box" style={{ marginTop: 16 }}>
                <div className="row row--between" style={{ marginBottom: 6 }}>
                  <b>{outline.title}</b>
                  <span className="faint small">
                    {outline.chapters.length} 个单元 ·{' '}
                    {outline.chapters.reduce((sum, c) => sum + c.kps.length, 0)} 个知识点
                  </span>
                </div>
                {outline.summary ? (
                  <p className="small muted" style={{ margin: '0 0 8px' }}>
                    {outline.summary}
                  </p>
                ) : null}
                <div className="scope-list" style={{ maxHeight: 250 }}>
                  {outline.chapters.map((ch, i) => (
                    <div key={`${ch.title}-${i}`} className="outline-item">
                      <div style={{ fontWeight: 800 }}>{ch.title}</div>
                      <div className="faint small">{ch.kps.map((k) => k.name).join('、')}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18, gap: 10 }}>
              <button type="button" className="btn" onClick={() => setGenOpen(false)} disabled={!!genBusy}>
                关闭
              </button>
              {outline ? (
                <button type="button" className="btn" onClick={() => void buildOutline()} disabled={!!genBusy}>
                  重新生成大纲
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => (outline ? void createGenerated() : void buildOutline())}
                disabled={!!genBusy}
              >
                {genBusy === 'outline'
                  ? '正在生成大纲…'
                  : genBusy === 'create'
                    ? '正在写入…'
                    : outline
                      ? '写入教材库'
                      : '生成大纲'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}