const intFmt = new Intl.NumberFormat()

export const formatInt = (n: number): string => intFmt.format(n)

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}

export function percent(part: number, total: number): string {
  if (total <= 0) return '—'
  return `${((part / total) * 100).toFixed(1)}%`
}

/** SQLite CURRENT_TIMESTAMP values are UTC without a zone marker. */
export function parseDbDate(value: string): Date {
  // A plain date (YYYY-MM-DD) is a calendar day, not a UTC instant.
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (d) return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]))
  return new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z')
}

export function formatDate(value: string): string {
  return parseDbDate(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Today's date (YYYY-MM-DD) in the user's local time zone. */
export function localIsoDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return 'under a second'
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`
}

export function relativeTime(value: string | null): string {
  if (!value) return 'never'
  const diff = Date.now() - parseDbDate(value).getTime()
  const min = Math.round(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} d ago`
  return formatDate(value)
}

export function formatDateTime(value: string): string {
  return parseDbDate(value).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function shortDay(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function shortMonth(isoMonth: string): string {
  const [y, m] = isoMonth.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'short' })
}
