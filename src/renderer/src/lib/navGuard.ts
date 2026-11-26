// A page with unsaved work registers a guard; navigation asks before leaving.

let guard: (() => boolean) | null = null

/** fn returns true when there are unsaved changes. Returns an unregister function. */
export function setUnsavedGuard(fn: () => boolean): () => void {
  guard = fn
  return () => {
    if (guard === fn) guard = null
  }
}

export function confirmLeave(): boolean {
  if (!guard || !guard()) return true
  return window.confirm('You have unsaved changes to this template. Leave without saving?')
}
