import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { api } from './api/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { OfflineBanner } from './components/OfflineBanner'
import { Toast } from './components/Toast'
import { ChildHome } from './pages/ChildHome'
import { MistakesPage } from './pages/MistakesPage'
import { ParentArea } from './pages/ParentArea'
import { PracticePage } from './pages/PracticePage'
import { StudyPage } from './pages/StudyPage'
import { DashboardPage } from './pages/parent/DashboardPage'
import { DataPage } from './pages/parent/DataPage'
import { HomeworkPage } from './pages/parent/HomeworkPage'
import { KnowledgeGraphPage } from './pages/parent/KnowledgeGraphPage'
import { LearnersPage } from './pages/parent/LearnersPage'
import { ModelConfigPage } from './pages/parent/ModelConfigPage'
import { QuestionReviewPage } from './pages/parent/QuestionReviewPage'
import { ReportPage } from './pages/parent/ReportPage'
import { TextbookDetailPage } from './pages/parent/TextbookDetailPage'
import { TextbooksPage } from './pages/parent/TextbooksPage'
import { WeaknessPage } from './pages/parent/WeaknessPage'
import { useAppStore } from './stores/useAppStore'
import { useTextbookStore } from './stores/useTextbookStore'
import { useUiMode } from './stores/useUiMode'

function AppRoutes(): React.ReactElement {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<ChildHome />} />
        <Route path="/practice" element={<PracticePage />} />
        <Route path="/study" element={<StudyPage />} />
        <Route path="/mistakes" element={<MistakesPage />} />
        <Route path="/parent" element={<ParentArea />}>
          <Route index element={<DashboardPage />} />
          <Route path="learners" element={<LearnersPage />} />
          <Route path="textbooks" element={<TextbooksPage />} />
          <Route path="textbooks/:id" element={<TextbookDetailPage />} />
          <Route path="knowledge" element={<KnowledgeGraphPage />} />
          <Route path="questions" element={<QuestionReviewPage />} />
          <Route path="report" element={<ReportPage />} />
          <Route path="homework" element={<HomeworkPage />} />
          <Route path="weakness" element={<WeaknessPage />} />
          <Route path="models" element={<ModelConfigPage />} />
          <Route path="data" element={<DataPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  )
}

export default function App(): React.ReactElement {
  const booted = useAppStore((s) => s.booted)
  const info = useAppStore((s) => s.info)
  const crashNoticeDismissed = useAppStore((s) => s.crashNoticeDismissed)
  const dismissCrashNotice = useAppStore((s) => s.dismissCrashNotice)
  const uiMode = useUiMode((s) => s.mode)

  useEffect(() => {
    void useAppStore.getState().boot()
    void useUiMode.getState().load()
    const setOnline = useAppStore.getState().setOnline
    const handleOnline = (): void => setOnline(true)
    const handleOffline = (): void => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    // 任务进度事件统一进入教材 store，教材库与详情页共享
    const offJob = api.onJobUpdate((job) => useTextbookStore.getState().applyJob(job))
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      offJob()
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.uiMode = uiMode
  }, [uiMode])

  if (!booted) {
    return (
      <div className="gate-wrap">
        <div className="col" style={{ alignItems: 'center', gap: 12 }}>
          <span className="spinner" style={{ width: 30, height: 30 }} />
          <span className="muted">正在准备 StudyBuddy…</span>
        </div>
      </div>
    )
  }

  return (
    <ErrorBoundary>
      <OfflineBanner />
      <AppRoutes />
      {info?.crashRecovered && !crashNoticeDismissed ? (
        <div className="modal-mask">
          <div className="modal">
            <h3 className="modal-title">已从上次异常退出中恢复</h3>
            <p className="muted" style={{ marginBottom: 18, lineHeight: 1.7 }}>
              上次应用没有正常关闭。你的教材、解析结果与学习进度都已保留；未完成的解析任务会自动重新排队继续处理，无需手动操作。
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn--primary" onClick={dismissCrashNotice}>
                知道了
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <Toast />
    </ErrorBoundary>
  )
}
