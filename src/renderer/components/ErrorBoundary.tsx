import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  message: string
}

/** 页面级错误边界：任何渲染异常都不让应用白屏，保留本地学习数据 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, message: error instanceof Error ? error.message : '未知错误' }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  private handleHome = (): void => {
    window.location.hash = '#/'
    this.setState({ hasError: false, message: '' })
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    return (
      <div className="gate-wrap">
        <div className="card gate-card">
          <h2 className="modal-title">页面遇到了一点小问题</h2>
          <p className="muted">学习数据已安全保存在本机，不会丢失。可以回到首页再试一次。</p>
          {this.state.message ? <p className="hint">错误信息：{this.state.message}</p> : null}
          <button type="button" className="btn btn--primary" onClick={this.handleHome}>
            回到首页
          </button>
        </div>
      </div>
    )
  }
}