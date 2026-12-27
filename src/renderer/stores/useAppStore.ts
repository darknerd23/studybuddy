import { create } from 'zustand'
import type { AppInfo } from '@shared/types'
import { api, errorMessage } from '../api/client'

export type ToastKind = 'info' | 'success' | 'error'

export interface Toast {
  id: number
  text: string
  kind: ToastKind
}

interface AppState {
  info: AppInfo | null
  settings: Record<string, unknown>
  hasPin: boolean | null
  parentUnlocked: boolean
  online: boolean
  booted: boolean
  toast: Toast | null
  crashNoticeDismissed: boolean
  boot(): Promise<void>
  setOnline(online: boolean): void
  unlockParent(): void
  lockParent(): void
  refreshPinStatus(): Promise<void>
  showToast(text: string, kind?: ToastKind): void
  dismissToast(): void
  setSetting(key: string, value: unknown): Promise<void>
  dismissCrashNotice(): void
}

let toastSeq = 0

export const useAppStore = create<AppState>((set, get) => ({
  info: null,
  settings: {},
  hasPin: null,
  parentUnlocked: false,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  booted: false,
  toast: null,
  crashNoticeDismissed: false,

  async boot() {
    try {
      const [info, settings, parent] = await Promise.all([
        api.appInfo(),
        api.settingsGetAll(),
        api.parentStatus()
      ])
      set({ info, settings, hasPin: parent.hasPin, booted: true })
    } catch (err) {
      set({ booted: true })
      get().showToast(errorMessage(err, '初始化失败，请重启应用'), 'error')
    }
  },

  setOnline(online) {
    set({ online })
  },

  unlockParent() {
    set({ parentUnlocked: true })
  },

  lockParent() {
    set({ parentUnlocked: false })
  },

  async refreshPinStatus() {
    try {
      const status = await api.parentStatus()
      set({ hasPin: status.hasPin })
    } catch {
      // 忽略刷新失败
    }
  },

  showToast(text, kind = 'info') {
    const id = ++toastSeq
    set({ toast: { id, text, kind } })
    setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null })
    }, kind === 'error' ? 5000 : 3200)
  },

  dismissToast() {
    set({ toast: null })
  },

  async setSetting(key, value) {
    try {
      const settings = await api.settingsSet(key, value)
      set({ settings })
    } catch (err) {
      get().showToast(errorMessage(err), 'error')
    }
  },

  dismissCrashNotice() {
    set({ crashNoticeDismissed: true })
  }
}))