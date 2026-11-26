import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ThemeProvider } from './hooks/useTheme'
import { ToastProvider } from './components/Toast'
import './styles/global.css'
import './styles/components.css'
import './styles/contacts.css'
import './styles/templates.css'
import './styles/campaigns.css'
import './styles/reports.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>
)
