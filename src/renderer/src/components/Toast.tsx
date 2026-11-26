import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'

type Tone = 'success' | 'danger' | 'info'
interface ToastItem {
  id: number
  tone: Tone
  title: string
  detail?: string
}

const ToastContext = createContext<(tone: Tone, title: string, detail?: string) => void>(() => undefined)
let nextId = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), [])
  const push = useCallback(
    (tone: Tone, title: string, detail?: string) => {
      const id = nextId++
      setItems((all) => [...all.slice(-3), { id, tone, title, detail }])
      setTimeout(() => dismiss(id), tone === 'danger' ? 9000 : 5000)
    },
    [dismiss]
  )
  const Icon = { success: CheckCircle2, danger: AlertCircle, info: Info }
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => {
          const I = Icon[t.tone]
          return (
            <div key={t.id} className={`toast toast-${t.tone}`}>
              <I size={17} />
              <div className="toast-text">
                <div className="toast-title">{t.title}</div>
                {t.detail && <div className="toast-detail">{t.detail}</div>}
              </div>
              <button className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
                <X size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  return useContext(ToastContext)
}

export function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  // Strip Electron's IPC wrapper text.
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
