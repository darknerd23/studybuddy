import { contextBridge, ipcRenderer, webUtils } from 'electron'

/**
 * 预加载脚本：只暴露受控的白名单能力，渲染进程拿不到 Node 权限。
 * 通道合法性由主进程的处理器注册决定（未注册的通道 invoke 会直接失败）。
 */
const studyApi = {
  invoke: (channel: string, payload?: unknown): Promise<unknown> => ipcRenderer.invoke(channel, payload),
  on: (event: string, listener: (data: unknown) => void): (() => void) => {
    const handler = (_event: unknown, data: unknown): void => listener(data)
    ipcRenderer.on(event, handler as Parameters<typeof ipcRenderer.on>[1])
    return () => {
      ipcRenderer.removeListener(event, handler as Parameters<typeof ipcRenderer.removeListener>[1])
    }
  },
  /** 拖拽文件时获取真实路径（Electron 32+ 已移除 File.path） */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('study', studyApi)

export type StudyApi = typeof studyApi