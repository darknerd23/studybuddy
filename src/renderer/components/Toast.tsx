import { motion, AnimatePresence } from 'framer-motion'
import { useAppStore } from '../stores/useAppStore'

export function Toast(): React.ReactElement {
  const toast = useAppStore((s) => s.toast)
  const dismiss = useAppStore((s) => s.dismissToast)
  return (
    <AnimatePresence>
      {toast ? (
        <motion.div
          key={toast.id}
          className={`toast ${toast.kind === 'error' ? 'toast--error' : toast.kind === 'success' ? 'toast--success' : ''}`}
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.97 }}
          transition={{ duration: 0.18 }}
          onClick={dismiss}
          role="status"
        >
          {toast.text}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}