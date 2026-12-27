import { create } from 'zustand'
import { uiModeForStages, type UiMode } from '@shared/enums'
import { api } from '../api/client'

interface UiModeState {
  mode: UiMode
  /** 是否已经从数据里判断过（判断前用 kid 做兜底，避免闪一下成人界面） */
  loaded: boolean
  load: () => Promise<void>
  setMode: (mode: UiMode) => void
}

/**
 * 界面模式：小朋友 / 少年 / 自学，按当前学习者的学段自动判断。
 * 只需在应用启动时判断一次（切换学习者会重启应用，因此不必监听数据库变化）。
 */
export const useUiMode = create<UiModeState>((set, get) => ({
  mode: 'kid',
  loaded: false,
  async load() {
    try {
      const scope = await api.practiceScope()
      set({ mode: uiModeForStages(scope.stages), loaded: true })
    } catch {
      set({ loaded: true })
    }
  },
  setMode(mode) {
    if (get().mode !== mode) set({ mode })
  }
}))

/** 给页面根节点用的 class：mode-kid / mode-teen / mode-adult */
export function uiModeClass(mode: UiMode): string {
  return `mode-${mode}`
}
