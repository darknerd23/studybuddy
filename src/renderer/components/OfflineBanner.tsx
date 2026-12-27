import { useAppStore } from '../stores/useAppStore'

export function OfflineBanner(): React.ReactElement | null {
  const online = useAppStore((s) => s.online)
  if (online) return null
  return (
    <div className="banner banner--offline" role="status">
      当前处于离线状态：已解析教材、本地练习、错题本仍可使用；AI 出题与作业识别等在线能力会降级为本地方案
    </div>
  )
}