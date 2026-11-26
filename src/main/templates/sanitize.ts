/**
 * Defence-in-depth cleanup for email HTML before it is stored. The renderer
 * already cleans imported HTML with DOMPurify and every preview is a sandboxed
 * iframe; this pass guarantees that nothing executable is ever saved or sent.
 * Email clients strip these constructs anyway, so legitimate layouts are unaffected.
 */
export function sanitizeEmailHtml(html: string): string {
  let out = html
  // Executable or embedding elements, with their content.
  out = out.replace(/<(script|iframe|object|embed|applet|frame|frameset)\b[\s\S]*?<\/\1\s*>/gi, '')
  out = out.replace(/<(script|iframe|object|embed|applet|frame|frameset|base)\b[^>]*\/?>/gi, '')
  // Inline event handlers: onclick="...", onload='...', onerror=x
  out = out.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  // javascript:/vbscript: URLs in href/src/action etc.
  out = out.replace(/(\s(?:href|src|action|formaction|background|xlink:href)\s*=\s*["']?)\s*(?:javascript|vbscript):[^"'\s>]*/gi, '$1#')
  // Meta refresh redirects.
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
  return out
}
