/**
 * Evidence on demand (Fase 10.3): renders the episode of a historical finding into a JPEG or an MP4 and returns the
 * boxes of the same frame. Image, clip and boxes come from the same render, so they cannot disagree.
 */
import { createHash } from 'node:crypto'
import type { Faena } from '../faena/load.ts'
import { renderPose } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import { findingRecipeSchema } from '../history/types.ts'
import type { FindingRecipe } from '../history/types.ts'
import { TICK_HZ } from '../world/types.ts'
import { cacheFor } from './cache.ts'
import type { Produced } from './cache.ts'
import { clipArgs, jpegArgs, startEncoder } from './encode.ts'
import { CLIP_FRAMES, DEFAULT_HEIGHT, DEFAULT_WIDTH, EpisodeError, newWorld, stageEpisode, THUMBNAIL_SEC, truthOfFrame } from './stage.ts'
import type { FrameTruth, Staged } from './stage.ts'
import type { EpisodeDeps, EvidenceKind, EvidenceResult } from './types.ts'

const MIN_SIDE = 160
const MAX_SIDE = 3840
/** Renders and encodes running at once. A clip takes the CPU for about a second. */
const MAX_CONCURRENT = 2
/** The event loop gets a turn every this many frames of a clip. */
const YIELD_EVERY_FRAMES = 8

class Gate {
  #active = 0
  readonly #waiting: (() => void)[] = []
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.#active >= MAX_CONCURRENT) await new Promise<void>(resolve => { this.#waiting.push(resolve) })
    this.#active++
    try {
      return await job()
    } finally {
      this.#active--
      this.#waiting.shift()?.()
    }
  }
}

const gate = new Gate()

function sizeOf(deps: { width?: number, height?: number }): { width: number, height: number } {
  const width = deps.width ?? DEFAULT_WIDTH
  const height = deps.height ?? DEFAULT_HEIGHT
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < MIN_SIDE || side > MAX_SIDE) throw new EpisodeError('invalid frame size')
  }
  return { width, height }
}

function parseRecipe(recipe: FindingRecipe): FindingRecipe {
  const parsed = findingRecipeSchema.safeParse(recipe)
  if (!parsed.success) throw new EpisodeError('invalid recipe')
  return parsed.data
}

/**
 * Revision of the drawing and the encoding. Bump it when a change of the renderer, the staging or the encoder changes
 * the pixels or the boxes of an episode: the cached files of the older revision become misses.
 */
export const RENDER_REVISION = 1

const faenaDigests = new WeakMap<Faena, string>()

function faenaDigest(faena: Faena): string {
  let digest = faenaDigests.get(faena)
  if (digest === undefined) {
    digest = createHash('sha256').update(JSON.stringify(faena)).digest('hex')
    faenaDigests.set(faena, digest)
  }
  return digest
}

/**
 * Render key of an episode: what decides its pixels and its boxes (the recipe, the frame size, the site and the
 * revision of the renderer). The cache serves a file only for the same key: a finding id of a new seed with another
 * recipe never gets the file of the old one. Exported for tests.
 */
export function renderKey(recipe: FindingRecipe, size: { width: number, height: number }, faena: Faena): string {
  return createHash('sha256')
    .update(JSON.stringify({ revision: RENDER_REVISION, recipe, size, faena: faenaDigest(faena) }))
    .digest('hex')
}

const yieldTurn = (): Promise<void> => new Promise<void>(resolve => { setImmediate(resolve) })

async function produceThumbnail(staged: Staged, deps: EpisodeDeps, tmpPath: string): Promise<Produced> {
  const { width, height } = staged.size
  const target = createRenderTarget(width, height)
  const world = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
  renderPose(world, staged.pose, staged.label, target)
  const truth = truthOfFrame(world, staged, target)
  const encoder = startEncoder(deps.spawn, deps.ffmpegPath, jpegArgs(width, height, tmpPath))
  try {
    await encoder.write(target.rgba.slice())
    await encoder.finish()
  } catch (error) {
    encoder.kill()
    throw error
  }
  return { frame: { width, height }, boxes: truth.boxes }
}

async function produceClip(staged: Staged, deps: EpisodeDeps, tmpPath: string): Promise<Produced> {
  const { width, height } = staged.size
  const target = createRenderTarget(width, height)
  const world = newWorld(staged, staged.startSec)
  const encoder = startEncoder(deps.spawn, deps.ffmpegPath, clipArgs(width, height, tmpPath))
  let truth: FrameTruth | null = null
  try {
    for (let i = 0; i < CLIP_FRAMES; i++) {
      renderPose(world, staged.pose, staged.label, target)
      // The boxes are those of the thumbnail frame: the same world tick, the same pixels.
      if (i === THUMBNAIL_SEC * TICK_HZ) truth = truthOfFrame(world, staged, target)
      await encoder.write(target.rgba.slice())
      world.step()
      if (i % YIELD_EVERY_FRAMES === YIELD_EVERY_FRAMES - 1) await yieldTurn()
    }
    await encoder.finish()
  } catch (error) {
    encoder.kill()
    throw error
  }
  if (truth === null) throw new EpisodeError('the clip has no thumbnail frame')
  return { durationMs: Math.round((CLIP_FRAMES / TICK_HZ) * 1000), frame: { width, height }, boxes: truth.boxes }
}

/**
 * Renders the thumbnail or the clip of the episode of a recipe, or returns the cached result of the same render key.
 * Concurrent calls for the same finding and kind render once. Never fails because the subject is hard to see: the staging corrects the camera.
 */
export function renderEvidence(recipe: FindingRecipe, kind: EvidenceKind, deps: EpisodeDeps): Promise<EvidenceResult> {
  let valid: FindingRecipe
  let size: { width: number, height: number }
  let cache: ReturnType<typeof cacheFor>
  try {
    valid = parseRecipe(recipe)
    size = sizeOf(deps)
    cache = cacheFor(deps.cacheDir, deps.cacheMaxBytes)
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new EpisodeError('invalid request'))
  }
  return cache.getOrCreate(valid.pointId, valid.findingId, kind, renderKey(valid, size, deps.faena), tmpPath => gate.run(async () => {
    const staged = stageEpisode(valid, { faena: deps.faena, ...size })
    if (staged.correction === 'unresolved') deps.log.warn('episode: the subject is not clearly visible', { pointId: valid.pointId, eventTypeId: valid.eventTypeId })
    return kind === 'thumbnail' ? produceThumbnail(staged, deps, tmpPath) : produceClip(staged, deps, tmpPath)
  }))
}

/**
 * The truth of the thumbnail frame, without encoding: the box of the subject and the boxes of the finding.
 * It equals the `boxes` of `renderEvidence`.
 */
export function episodeTruth(recipe: FindingRecipe, deps: Pick<EpisodeDeps, 'faena' | 'width' | 'height'>): {
  frame: { width: number, height: number }
  subject: { bbox: [number, number, number, number], visiblePx: number }
  boxes: EvidenceResult['boxes']
} {
  const valid = parseRecipe(recipe)
  const size = sizeOf(deps)
  const staged = stageEpisode(valid, { faena: deps.faena, ...size })
  const target = createRenderTarget(size.width, size.height)
  const world = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
  renderPose(world, staged.pose, staged.label, target)
  const truth = truthOfFrame(world, staged, target)
  return { frame: size, subject: truth.subject, boxes: truth.boxes }
}
