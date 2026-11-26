/**
 * Plain-text alternative generated from email HTML. Sending a text part next
 * to the HTML improves deliverability and accessibility.
 */
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", zwnj: '', '#847': '', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    const k = e.toLowerCase()
    if (k in ENTITIES) return ENTITIES[k]
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16))
    if (k.startsWith('#')) {
      const n = parseInt(k.slice(1), 10)
      return n === 847 || n === 8204 ? '' : String.fromCodePoint(n)
    }
    return m
  })
}

export function htmlToText(html: string): string {
  let s = html
  s = s.replace(/<!--[\s\S]*?-->/g, '') // includes Outlook conditional comments
  s = s.replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, '')
  // Hidden blocks (e.g. the preheader) are not part of the readable text.
  s = s.replace(/<div\b[^>]*style="[^"]*display:\s*none[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '')
  s = s.replace(/<img\b[^>]*\balt="([^"]+)"[^>]*>/gi, ' $1 ')
  s = s.replace(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const text = decode(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    const url = decode(href)
    if (!text || url.startsWith('#')) return text
    if (text === url || url === `mailto:${text}`) return text
    return `${text} (${url})`
  })
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|div|tr|h[1-6]|li|table|section|blockquote)>/gi, '\n\n')
  s = s.replace(/<li\b[^>]*>/gi, '• ')
  s = s.replace(/<[^>]+>/g, ' ')
  s = decode(s)
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
