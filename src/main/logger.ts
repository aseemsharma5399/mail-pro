import { app } from 'electron'
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

type Level = 'debug' | 'info' | 'warn' | 'error'

const RETAIN_DAYS = 14
let logDir: string | null = null

export function getLogDirectory(): string {
  if (!logDir) {
    logDir = join(app.getPath('userData'), 'logs')
    mkdirSync(logDir, { recursive: true })
    pruneOldLogs(logDir)
  }
  return logDir
}

function pruneOldLogs(dir: string): void {
  const cutoff = Date.now() - RETAIN_DAYS * 24 * 60 * 60 * 1000
  try {
    for (const file of readdirSync(dir)) {
      const full = join(dir, file)
      if (statSync(full).mtimeMs < cutoff) unlinkSync(full)
    }
  } catch {
    // Log pruning is best-effort.
  }
}

function serialize(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack ?? ''}`
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function write(level: Level, scope: string, message: string, extra: unknown[]): void {
  const now = new Date()
  const line = `${now.toISOString()} [${level.toUpperCase()}] [${scope}] ${message}${
    extra.length ? ' ' + extra.map(serialize).join(' ') : ''
  }\n`
  if (level === 'error') console.error(line.trimEnd())
  else console.log(line.trimEnd())
  try {
    const day = now.toISOString().slice(0, 10)
    appendFileSync(join(getLogDirectory(), `main-${day}.log`), line, 'utf8')
  } catch {
    // Never let logging crash the app.
  }
}

export function createLogger(scope: string) {
  return {
    debug: (msg: string, ...extra: unknown[]) => write('debug', scope, msg, extra),
    info: (msg: string, ...extra: unknown[]) => write('info', scope, msg, extra),
    warn: (msg: string, ...extra: unknown[]) => write('warn', scope, msg, extra),
    error: (msg: string, ...extra: unknown[]) => write('error', scope, msg, extra)
  }
}

export const logger = createLogger('app')
