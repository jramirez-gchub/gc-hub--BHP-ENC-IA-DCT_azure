/** Streams an evidence file (thumbnail or clip) with support for one `Range`. */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError } from './http.ts'

interface ByteRange { start: number, end: number }

/** Parses a single `bytes=` range. Returns `null` for no range, throws 416 for an unsatisfiable one. */
export function parseRange(header: string | undefined, size: number): ByteRange | null {
  if (header === undefined) return null
  const unsatisfiable = new HttpError(416, 'range_not_satisfiable', 'range not satisfiable', { 'Content-Range': `bytes */${size}` })
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m) throw unsatisfiable
  const [, a = '', b = ''] = m
  if (a === '' && b === '') throw unsatisfiable
  let start: number
  let end: number
  if (a === '') {
    const suffix = Number(b)
    if (suffix === 0) throw unsatisfiable
    start = Math.max(0, size - suffix)
    end = size - 1
  }
  else {
    start = Number(a)
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  }
  if (!Number.isSafeInteger(start) || start >= size || end < start) throw unsatisfiable
  return { start, end }
}

export async function sendFile(req: IncomingMessage, res: ServerResponse, path: string, contentType: string): Promise<void> {
  let size: number
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error('not a file')
    size = info.size
  }
  catch {
    throw new HttpError(404, 'not_found', 'not found')
  }
  const range = parseRange(req.headers.range, size)
  const base = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
  if (size === 0) {
    res.writeHead(200, { ...base, 'Content-Length': 0 })
    res.end()
    return
  }
  const start = range?.start ?? 0
  const end = range?.end ?? size - 1
  res.writeHead(range ? 206 : 200, {
    ...base,
    'Content-Length': end - start + 1,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(path, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}
