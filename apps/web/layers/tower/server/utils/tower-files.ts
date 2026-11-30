// Sends the verified files of the edges (evidence and snapshots) to the browser. The path of a file is set by the
// store after a verified upload (server/edge/evidence.ts). It never comes from the request.
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { H3Event } from 'h3'

const MAX_IMAGE_BYTES = 2_000_000

function privateMediaHeaders(event: H3Event, type: string) {
  setResponseHeaders(event, {
    'Content-Type': type,
    // Evidence is personal-adjacent data: no shared or disk cache.
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
}

/** Sends a stored JPEG. 404 when the file is gone or too large. */
export async function sendImage(event: H3Event, file: string) {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile() || info.size > MAX_IMAGE_BYTES) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  privateMediaHeaders(event, 'image/jpeg')
  return readFile(file)
}

/** Sends a stored mp4 file with HTTP Range support (needed by <video> to seek). */
export async function sendVideo(event: H3Event, file: string) {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const { size } = info
  privateMediaHeaders(event, 'video/mp4')
  setResponseHeader(event, 'Accept-Ranges', 'bytes')
  const range = getRequestHeader(event, 'range')
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null
  if (!match || (!match[1] && !match[2])) {
    setResponseHeader(event, 'Content-Length', size)
    return sendStream(event, createReadStream(file))
  }
  let start = match[1] ? Number(match[1]) : size - Number(match[2])
  let end = match[1] && match[2] ? Number(match[2]) : size - 1
  start = Math.max(0, start)
  end = Math.min(end, size - 1)
  if (start > end || start >= size) {
    setResponseHeader(event, 'Content-Range', `bytes */${size}`)
    throw createError({ statusCode: 416, statusMessage: 'Range not satisfiable' })
  }
  setResponseStatus(event, 206)
  setResponseHeaders(event, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 })
  return sendStream(event, createReadStream(file, { start, end }))
}
