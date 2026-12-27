import { create } from 'zustand'
import type { ImportResult, JobDTO, TextbookSummary } from '@shared/types'
import { api, errorMessage } from '../api/client'
import { useAppStore } from './useAppStore'

interface TextbookState {
  items: TextbookSummary[]
  loading: boolean
  importing: boolean
  jobs: Record<string, JobDTO>
  lastImport: ImportResult | null
  load(): Promise<void>
  seedJobs(): Promise<void>
  applyJob(job: JobDTO): void
  importByPicker(): Promise<ImportResult | null>
  importPaths(
    paths: string[],
    meta?: { stage?: string; grade?: number; subject?: string }
  ): Promise<ImportResult | null>
  reparse(id: string): Promise<void>
  remove(id: string): Promise<void>
  restore(id: string): Promise<void>
  purge(id: string): Promise<void>
}

let reloadTimer: ReturnType<typeof setTimeout> | null = null

function scheduleReload(get: () => TextbookState): void {
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    void get().load()
  }, 160)
}

export const useTextbookStore = create<TextbookState>((set, get) => ({
  items: [],
  loading: false,
  importing: false,
  jobs: {},
  lastImport: null,

  async load() {
    set({ loading: true })
    try {
      const items = await api.textbookList(true)
      set({ items })
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '读取教材列表失败'), 'error')
    } finally {
      set({ loading: false })
    }
  },

  async seedJobs() {
    try {
      const list = await api.jobList(50)
      const jobs: Record<string, JobDTO> = { ...get().jobs }
      for (const job of list) jobs[job.id] = job
      set({ jobs })
    } catch {
      // 忽略任务列表读取失败
    }
  },

  applyJob(job) {
    set({ jobs: { ...get().jobs, [job.id]: job } })
    if (job.type === 'parse_textbook' && ['done', 'failed', 'canceled'].includes(job.status)) {
      scheduleReload(get)
    }
  },

  async importByPicker() {
    if (get().importing) return null
    set({ importing: true })
    try {
      const res = await api.pickAndImport()
      if (res.imported.length > 0 || res.duplicates.length > 0 || res.failed.length > 0) {
        set({ lastImport: res })
        scheduleReload(get)
      }
      return res
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '导入失败'), 'error')
      return null
    } finally {
      set({ importing: false })
    }
  },

  async importPaths(paths, meta) {
    if (paths.length === 0 || get().importing) return null
    set({ importing: true })
    try {
      const res = await api.importPaths(paths, meta)
      set({ lastImport: res })
      scheduleReload(get)
      return res
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '导入失败'), 'error')
      return null
    } finally {
      set({ importing: false })
    }
  },

  async reparse(id) {
    try {
      const result = await api.textbookReparse(id)
      useAppStore.getState().showToast(`已开始重新解析（v${result.versionNo}），请稍候`, 'info')
      scheduleReload(get)
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '重新解析失败'), 'error')
      throw err
    }
  },

  async remove(id) {
    try {
      await api.textbookDelete(id)
      useAppStore.getState().showToast('已移到回收站，可随时恢复', 'success')
      await get().load()
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '删除失败'), 'error')
      throw err
    }
  },

  async purge(id) {
    try {
      const res = await api.textbookPurge(id)
      useAppStore
        .getState()
        .showToast(`已永久删除：${res.kps} 个知识点、${res.questions} 道题、${res.mistakes} 条错题`, 'success')
      await get().load()
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '永久删除失败'), 'error')
      throw err
    }
  },

  async restore(id) {
    try {
      await api.textbookRestore(id)
      useAppStore.getState().showToast('已恢复教材', 'success')
      await get().load()
    } catch (err) {
      useAppStore.getState().showToast(errorMessage(err, '恢复失败'), 'error')
      throw err
    }
  }
}))