import { useMemo } from 'react'
import { useTheme } from './useTheme'

export interface ChartColors {
  accent: string
  success: string
  danger: string
  warning: string
  info: string
  grid: string
  axis: string
  tooltipBg: string
  tooltipBorder: string
  text: string
  series: string[]
}

/** Reads chart colours from CSS custom properties so charts follow the theme. */
export function useChartColors(): ChartColors {
  const { resolved } = useTheme()
  return useMemo(() => {
    const s = getComputedStyle(document.documentElement)
    const v = (name: string) => s.getPropertyValue(name).trim()
    return {
      accent: v('--accent'),
      success: v('--success'),
      danger: v('--danger'),
      warning: v('--warning'),
      info: v('--info'),
      grid: v('--chart-grid'),
      axis: v('--text-muted'),
      tooltipBg: v('--surface-raised'),
      tooltipBorder: v('--border'),
      text: v('--text'),
      series: [v('--accent'), v('--info'), v('--success'), v('--warning'), v('--pink'), v('--teal')]
    }
  }, [resolved])
}
