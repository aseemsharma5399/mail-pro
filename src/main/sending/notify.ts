// Throttled "queue changed" notification shared by the engine and IPC handlers.

let listener: (() => void) | null = null
let timer: NodeJS.Timeout | null = null

export function setQueueListener(fn: () => void): void {
  listener = fn
}

/** Coalesces bursts of changes into at most one notification every 300 ms. */
export function notifyQueueChanged(): void {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    listener?.()
  }, 300)
}
