// Mock mode only (ADR 0011). Aligns the evidence boxes with the synthetic image that the server sends.
// The fixture boxes are random. Each synthetic video has per-frame annotations in "<video>.json".
// The thumbnail is the middle frame of the video (Ola1_Videos_Sinteticos/generador/engine.py),
// so the boxes come from the annotations of that frame.
import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import type { DatasetFinding } from '../../shared/ola1-compute'
import type { Ola1Dataset } from './ola1-mock'

type Bbox = [number, number, number, number]
type Box = DatasetFinding['evidence']['boxes'][number]
type ResolveFile = (name: string) => Promise<string | null>

const MAX_SIDECAR_BYTES = 5_000_000
const COMPLIANT_LABEL = 'Persona con EPP'
/** Person silhouette of the placeholder SVG (ola1-media.ts placeholderSvg, viewBox 640 x 360). */
export const PLACEHOLDER_PERSON_BOX: Bbox = [0.3906, 0.2611, 0.0531, 0.2667]

const pixelBox = z.tuple([z.number(), z.number(), z.number().nonnegative(), z.number().nonnegative()])
const sidecarSchema = z.object({
  fps: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  events: z.array(z.object({ type: z.string().max(60), track_id: z.string().max(20), start_f: z.number().int(), end_f: z.number().int() })).max(200),
  frames_data: z.array(z.unknown()).min(1).max(20_000),
})
const frameSchema = z.object({
  f: z.number().int(),
  objects: z.array(z.object({
    id: z.string().max(20),
    cls: z.string().max(20),
    bbox: pixelBox,
    helmet: z.boolean().optional(),
    vest: z.boolean().optional(),
  })).max(500),
})

interface PersonBox { id: string, bbox: Bbox, compliant: boolean }
export interface ThumbnailAnnotation {
  /** Events active on the thumbnail frame: synthetic type and track id. */
  events: { type: string, trackId: string, startSeconds: number }[]
  persons: PersonBox[]
}

const clamp = (n: number) => Math.min(1, Math.max(0, n))
const r4 = (n: number) => Math.round(n * 10_000) / 10_000

/** Reads the annotations of the thumbnail frame of a video. Null if the file is missing or invalid. */
export async function loadThumbnailAnnotation(video: string, resolveFile: ResolveFile): Promise<ThumbnailAnnotation | null> {
  const file = await resolveFile(video.replace(/\.mp4$/, '.json'))
  if (!file || (await stat(file)).size > MAX_SIDECAR_BYTES) return null
  const sidecar = sidecarSchema.safeParse(JSON.parse(await readFile(file, 'utf8')))
  if (!sidecar.success) return null
  const { fps, width, height, events, frames_data: frames } = sidecar.data
  const frame = frameSchema.safeParse(frames[Math.floor(frames.length / 2)])
  if (!frame.success) return null
  const at = frame.data.f
  const normalize = ([x, y, w, h]: Bbox): Bbox => {
    const left = clamp(x / width)
    const top = clamp(y / height)
    return [r4(left), r4(top), r4(clamp((x + w) / width) - left), r4(clamp((y + h) / height) - top)]
  }
  return {
    events: events.filter(e => e.start_f <= at && at <= e.end_f).map(e => ({ type: e.type, trackId: e.track_id, startSeconds: Math.round((e.start_f / fps) * 100) / 100 })),
    persons: frame.data.objects
      .filter(o => o.cls === 'persona')
      .map(o => ({ id: o.id, bbox: normalize(o.bbox), compliant: o.helmet === true && o.vest === true }))
      .filter(p => p.bbox[2] > 0 && p.bbox[3] > 0),
  }
}

/**
 * Boxes of one finding on the thumbnail frame. Red boxes on the persons of the active events of the
 * finding type. Green boxes on the other persons with complete PPE. Other violations stay without a box:
 * they belong to other findings.
 */
export function boxesFor(annotation: ThumbnailAnnotation, syntheticType: string, label: string): Box[] {
  const targets = new Set(annotation.events.filter(e => e.type === syntheticType).map(e => e.trackId))
  return annotation.persons.flatMap((p): Box[] => {
    if (targets.has(p.id)) return [{ label, ok: false, bbox: p.bbox }]
    return p.compliant ? [{ label: COMPLIANT_LABEL, ok: true, bbox: p.bbox }] : []
  })
}

/** Stable index from a finding id, so a finding always gets the same replacement video. */
function stableIndex(id: string, length: number): number {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % length
}

const VIDEO_NAME = /^[\w-]{1,120}\.mp4$/
const thumbnailOf = (video: string) => video.replace(/\.mp4$/, '_miniatura.jpg')

/**
 * Rewrites the evidence of every finding with a synthetic source, in place, once per dataset load:
 * 1. If the thumbnail of the fixture video does not show the event type, it picks a video whose thumbnail does.
 * 2. It sets the boxes from the annotations of the thumbnail frame.
 * If the thumbnail file does not exist, the server sends a placeholder SVG, so the box goes on its silhouette.
 * If the thumbnail exists without annotations, the finding has no boxes (a random box would be wrong).
 */
export async function alignSyntheticEvidence(ds: Ola1Dataset, resolve: { sidecar: ResolveFile, media: ResolveFile }): Promise<void> {
  const videos = [...new Set(ds.findings.flatMap(f => f.evidence.syntheticSource?.video ?? []))].filter(v => VIDEO_NAME.test(v)).sort()
  const annotations = new Map<string, ThumbnailAnnotation>()
  const thumbnails = new Set<string>()
  for (const video of videos) {
    const annotation = await loadThumbnailAnnotation(video, resolve.sidecar).catch(() => null)
    if (annotation) annotations.set(video, annotation)
    if (await resolve.media(thumbnailOf(video))) thumbnails.add(video)
  }
  const showsType = (video: string, type: string) => annotations.get(video)?.events.some(e => e.type === type) ?? false

  for (const f of ds.findings) {
    const source = f.evidence.syntheticSource
    const type = ds.eventTypes.get(f.typeId)
    if (!source || !type || !VIDEO_NAME.test(source.video)) continue
    const syntheticType = type.syntheticType ?? ''
    if (!thumbnails.has(source.video) && !annotations.has(source.video)) {
      f.evidence = { ...f.evidence, boxes: [{ label: type.label, ok: false, bbox: PLACEHOLDER_PERSON_BOX }] }
      continue
    }
    let video = source.video
    if (!showsType(video, syntheticType)) {
      const options = videos.filter(v => showsType(v, syntheticType))
      if (options.length) video = options[stableIndex(f.id, options.length)]!
    }
    const annotation = annotations.get(video)
    const event = annotation?.events.find(e => e.type === syntheticType)
    f.evidence = {
      ...f.evidence,
      boxes: annotation ? boxesFor(annotation, syntheticType, type.label) : [],
      syntheticSource: {
        video,
        startSeconds: video === source.video ? source.startSeconds : (event?.startSeconds ?? 0),
        thumbnail: video === source.video ? source.thumbnail : thumbnailOf(video),
      },
    }
  }
}
