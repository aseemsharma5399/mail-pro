import { createReadStream, openSync, readSync, closeSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { Transform } from 'node:stream'
import Papa from 'papaparse'
import ExcelJS from 'exceljs'
import { UserError } from '../../userError'

// Streaming readers for CSV/TSV and XLSX. Rows are yielded one at a time so
// files with hundreds of thousands of rows never have to fit in memory.

export type FileKind = 'csv' | 'xlsx'

export function detectKind(path: string): FileKind {
  const ext = extname(path).toLowerCase()
  if (ext === '.csv' || ext === '.txt' || ext === '.tsv') return 'csv'
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx'
  if (ext === '.xls') throw new UserError('Old .xls files are not supported. Open the file in Excel and save it as .xlsx or .csv.')
  throw new UserError(`Unsupported file type "${ext || 'none'}". Choose a .csv or .xlsx file.`)
}

/** Detects UTF-16 (Excel "Unicode Text"), UTF-8, or falls back to Windows-1252/Latin-1. */
export function detectEncoding(path: string): BufferEncoding {
  const fd = openSync(path, 'r')
  const buf = Buffer.alloc(65536)
  const n = readSync(fd, buf, 0, buf.length, 0)
  closeSync(fd)
  const head = buf.subarray(0, n)
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf16le'
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return 'utf8'
  // Trim a possibly cut multi-byte sequence at the end before strict decoding.
  let end = head.length
  while (end > 0 && end > head.length - 4 && (head[end - 1] & 0xc0) === 0x80) end--
  if (end > 0 && head[end - 1] >= 0xc0) end--
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, end))
    return 'utf8'
  } catch {
    return 'latin1'
  }
}

/** Picks the delimiter that appears most in the first line: comma, semicolon, tab or pipe. */
export function detectDelimiter(path: string, encoding: BufferEncoding): string {
  const fd = openSync(path, 'r')
  const buf = Buffer.alloc(65536)
  const n = readSync(fd, buf, 0, buf.length, 0)
  closeSync(fd)
  const text = buf.subarray(0, n).toString(encoding).replace(/^﻿/, '')
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? ''
  // Ignore delimiters inside quoted sections.
  const unquoted = firstLine.replace(/"[^"]*"/g, '')
  const candidates = [',', ';', '\t', '|']
  let best = ','
  let bestCount = 0
  for (const d of candidates) {
    const count = unquoted.split(d).length - 1
    if (count > bestCount) {
      best = d
      bestCount = count
    }
  }
  return best
}

export function cellToString(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return ''
    return v.toISOString().slice(0, 10)
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join('').trim()
    if ('text' in o && typeof o.text === 'string') return o.text.trim() // hyperlink cell
    if ('result' in o) return cellToString(o.result) // formula
    if ('error' in o) return ''
    return ''
  }
  return String(v).trim()
}

/** A row plus its 1-based row number in the source file (as Excel would show it). */
export interface SourceRow {
  n: number
  cells: string[]
}

export interface RowStream {
  rows: AsyncGenerator<SourceRow>
  bytesRead: () => number
  totalBytes: number
}

function counting(onBytes: (n: number) => void): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      onBytes(chunk.length)
      cb(null, chunk)
    }
  })
}

async function* csvRows(path: string, onBytes: (n: number) => void): AsyncGenerator<SourceRow> {
  const encoding = detectEncoding(path)
  const delimiter = detectDelimiter(path, encoding)
  const parser = Papa.parse(Papa.NODE_STREAM_INPUT, { skipEmptyLines: false, delimiter }) as unknown as NodeJS.ReadableStream &
    NodeJS.WritableStream
  const source = createReadStream(path)
  source.pipe(counting(onBytes)).setEncoding(encoding).pipe(parser as unknown as NodeJS.WritableStream)
  try {
    let n = 0
    for await (const row of parser as AsyncIterable<string[]>) {
      n++
      const cells = (row as string[]).map((c) => (typeof c === 'string' ? c : String(c ?? '')))
      if (n === 1 && cells.length) cells[0] = cells[0].replace(/^﻿/, '')
      yield { n, cells: cells.map((c) => c.trim()) }
    }
  } finally {
    source.destroy()
  }
}

async function* xlsxRows(path: string, onBytes: (n: number) => void): AsyncGenerator<SourceRow> {
  const source = createReadStream(path)
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(source.pipe(counting(onBytes)), {
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'cache', // needed so date cells come back as Date objects
    worksheets: 'emit',
    entries: 'emit'
  })
  try {
    // Only the first worksheet is imported.
    for await (const sheet of reader) {
      for await (const row of sheet as AsyncIterable<ExcelJS.Row>) {
        const values = (row.values as unknown[]) ?? []
        const cells: string[] = []
        for (let i = 1; i < values.length; i++) cells.push(cellToString(values[i]))
        yield { n: row.number, cells }
      }
      break
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/end of central directory|invalid signature|zip/i.test(msg)) {
      throw new UserError('This file is not a valid .xlsx workbook. If it is password-protected, remove the password first.')
    }
    throw err
  } finally {
    source.destroy()
  }
}

export function openRows(path: string): RowStream {
  const kind = detectKind(path)
  let read = 0
  const onBytes = (n: number) => (read += n)
  return {
    rows: kind === 'csv' ? csvRows(path, onBytes) : xlsxRows(path, onBytes),
    bytesRead: () => read,
    totalBytes: statSync(path).size
  }
}

export function makeHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>()
  return raw.map((h, i) => {
    let name = h.trim() || `Column ${i + 1}`
    const n = (seen.get(name.toLowerCase()) ?? 0) + 1
    seen.set(name.toLowerCase(), n)
    if (n > 1) name = `${name} (${n})`
    return name
  })
}

export interface FilePreview {
  fileName: string
  fileSizeBytes: number
  kind: FileKind
  headers: string[]
  sampleRows: string[][]
}

/** Reads the header row and up to `sampleSize` data rows. */
export async function readPreview(path: string, sampleSize = 20): Promise<FilePreview> {
  const kind = detectKind(path)
  const { rows, totalBytes } = openRows(path)
  let headers: string[] | null = null
  const sample: string[][] = []
  for await (const { cells } of rows) {
    if (cells.every((c) => c === '')) continue
    if (!headers) {
      headers = makeHeaders(cells)
      continue
    }
    sample.push(cells)
    if (sample.length >= sampleSize) break
  }
  await rows.return(undefined)
  if (!headers) throw new UserError('The file is empty.')
  // Make every row as wide as the header.
  const width = Math.max(headers.length, ...sample.map((r) => r.length))
  while (headers.length < width) headers.push(`Column ${headers.length + 1}`)
  return {
    fileName: basename(path),
    fileSizeBytes: totalBytes,
    kind,
    headers,
    sampleRows: sample.map((r) => headers!.map((_, i) => r[i] ?? ''))
  }
}
