// Media for the Ola 1 mock mode: thumbnails and clips from the synthetic video folder.
// File names come from fixtures, never from the request. The path must stay inside the folder.
import { createReadStream } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { H3Event } from 'h3'
import { ola1Config } from './ola1-mock'

const MEDIA_NAME = /^[\w-]{1,120}\.(?:jpg|mp4)$/
/** Annotation files of the synthetic videos. Only the server reads them. No endpoint sends them. */
const SIDECAR_NAME = /^[\w-]{1,120}\.json$/
const MAX_IMAGE_BYTES = 2_000_000

async function resolveInMediaDir(name: string | undefined, pattern: RegExp): Promise<string | null> {
  const dir = ola1Config().syntheticMediaDir
  if (!dir || !name || !pattern.test(name)) return null
  try {
    const root = await realpath(dir)
    const file = await realpath(join(root, name))
    if (!file.startsWith(root + sep)) return null
    return (await stat(file)).isFile() ? file : null
  }
  catch {
    return null
  }
}

/** Absolute path of a synthetic image or video, or null if the folder or the file does not exist. */
export function syntheticMediaPath(name: string | undefined): Promise<string | null> {
  return resolveInMediaDir(name, MEDIA_NAME)
}

/** Absolute path of the annotation file of a synthetic video. Only for ola1-synthetic-evidence.ts. */
export function syntheticSidecarPath(name: string | undefined): Promise<string | null> {
  return resolveInMediaDir(name, SIDECAR_NAME)
}

function privateMediaHeaders(event: H3Event, type: string) {
  setResponseHeaders(event, {
    'Content-Type': type,
    // Evidence is personal-adjacent data: no shared or disk cache.
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
}

const escapeXml = (text: string) => text.replace(/[^\w ·:.\-áéíóúñÁÉÍÓÚÑ]/g, '')

/** Neutral placeholder when the synthetic media folder is not configured. No user input reaches it. */
export function placeholderSvg(event: H3Event, title: string, subtitle: string): string {
  privateMediaHeaders(event, 'image/svg+xml; charset=utf-8')
  setResponseHeader(event, 'Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
<rect width="640" height="360" fill="#3f3f46"/>
<path d="M0 260 L160 200 L300 240 L460 170 L640 230 L640 360 L0 360 Z" fill="#52525b"/>
<rect x="250" y="120" width="34" height="70" rx="6" fill="#71717a"/>
<circle cx="267" cy="108" r="14" fill="#71717a"/>
<text x="24" y="40" fill="#fafafa" font-family="sans-serif" font-size="20" font-weight="600">${escapeXml(title)}</text>
<text x="24" y="66" fill="#d4d4d8" font-family="sans-serif" font-size="14">${escapeXml(subtitle)}</text>
<text x="24" y="336" fill="#d4d4d8" font-family="sans-serif" font-size="12">Imagen de reemplazo · datos simulados · anonimizada en el origen</text>
</svg>`
}

export async function sendImage(event: H3Event, file: string | null, title: string, subtitle: string) {
  if (!file) return placeholderSvg(event, title, subtitle)
  const info = await stat(file)
  if (info.size > MAX_IMAGE_BYTES) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  privateMediaHeaders(event, 'image/jpeg')
  return readFile(file)
}

/** Sends an mp4 file with HTTP Range support (needed by <video> to seek). */
export async function sendVideo(event: H3Event, file: string) {
  const { size } = await stat(file)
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
