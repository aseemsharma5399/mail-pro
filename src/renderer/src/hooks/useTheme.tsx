import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { ResolvedTheme, ThemeSetting } from '@shared/types'

interface ThemeContextValue {
  setting: ThemeSetting
  resolved: ResolvedTheme
  setTheme: (theme: ThemeSetting) => Promise<void>
}

const ThemeContext = createContext<ThemeContextValue | null>(null)
const media = window.matchMedia('(prefers-color-scheme: dark)')

function resolve(setting: ThemeSetting): ResolvedTheme {
  if (setting === 'system') return media.matches ? 'dark' : 'light'
  return setting
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [setting, setSetting] = useState<ThemeSetting>('dark')
  const [resolved, setResolved] = useState<ResolvedTheme>('dark')

  useEffect(() => {
    window.api.settings
      .getAll()
      .then((s) => setSetting(s.theme))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    const apply = () => {
      const next = resolve(setting)
      // Set the attribute before re-rendering so CSS-variable readers see the new theme.
      document.documentElement.dataset.theme = next
      setResolved(next)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [setting])

  useEffect(() => {
    window.api.window.setTitleBarTheme(resolved).catch(() => undefined)
  }, [resolved])

  const setTheme = useCallback(async (theme: ThemeSetting) => {
    const saved = await window.api.settings.set('theme', theme)
    setSetting(saved.theme)
  }, [])

  return <ThemeContext.Provider value={{ setting, resolved, setTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider')
  return ctx
}
