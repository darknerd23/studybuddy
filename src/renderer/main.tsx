import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/qbutton.css'
import './styles/practice.css'
import App from './App'

const container = document.getElementById('root')
if (!container) throw new Error('未找到应用挂载节点')

createRoot(container).render(<App />)