import type { ChartColors } from '../hooks/useChartColors'

/** Shared Recharts tooltip/axis styling so every chart follows the theme. */
export function chartStyle(c: ChartColors) {
  return {
    tooltip: {
      contentStyle: { background: c.tooltipBg, border: `1px solid ${c.tooltipBorder}`, borderRadius: 10, color: c.text, fontSize: 12 },
      labelStyle: { color: c.text, fontWeight: 600 },
      itemStyle: { color: c.text }
    },
    axis: { stroke: c.axis, fontSize: 11, tickLine: false, axisLine: false } as const
  }
}
