/**
 * Evidence on demand (contract v0.2, command `evidence.fetch`). The cloud asks for the photo or the clip of a finding.
 *   - A live finding of this edge whose file exists (recorder): the edge answers with its hash, size, frame and boxes,
 *     then uploads it again through the evidence uploader. The upload starts only after the response is published
 *     (`afterResponse`): the cloud learns the expected hash and size from the response and answers 404 before it.
 *   - A historical finding (its id is in the recipes of this point): the episode renderer draws it (photo, clip and
 *     boxes from the same drawing), then the file goes the same way.
 *   - Anything else: `not_found`.
 * The renders are bounded: 2 at a time and 8 waiting. More gives `busy`. Two requests for the same file share one
 * render. The response waits for the render (a photo takes tenths of a second, a clip 1 to 2 s).
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { EvidenceFetchRequest } from '@gchub/edge-contract'
import { CLIP_SECONDS } from '../evidence/recorder.ts'
import type { FindingRecipe } from '../history/types.ts'
import type { FindingsStore, Logger } from '../runtime/context.ts'
import type { CommandOutcome } from './commands.ts'
import type { EvidenceFileKind } from './uploader.ts'

export const MAX_RUNNING_RENDERS = 2
export const MAX_QUEUED_RENDERS = 8

/** What the episode renderer returns for one file (same shape as `renderEvidence` of `src/episodes/`). */
export interface RenderedEvidence {
  path: string
  sha256: string
  bytes: number
  durationMs?: number
  frame: { width: number, height: number }
  boxes: { kind: 'person' | 'vehicle', bbox: [number, number, number, number] }[]
}

export type RenderEvidenceFn = (recipe: FindingRecipe, kind: EvidenceFileKind) => Promise<RenderedEvidence>

/** Thrown by a renderer that has no episode for the recipe. */
export class EvidenceNotFoundError extends Error {
  override name = 'EvidenceNotFoundError'
}

export interface UploadRequest {
  findingId: string
  kind: EvidenceFileKind
  path: string
  sha256: string
  bytes: number
}

export interface EvidenceFetcherOptions {
  /** Live findings of the detector of this point. */
  findings?: FindingsStore
  /** Recipes of the historical findings of this point, by finding id. */
  recipes: ReadonlyMap<string, FindingRecipe>
  render: RenderEvidenceFn
  log: Logger
  maxRunning?: number
  maxQueued?: number
}

const rejected = (errorCode: CommandOutcome['errorCode'], reason: string): CommandOutcome => ({ status: 'rejected', errorCode, result: null, reason })

export class EvidenceFetcher {
  #o: EvidenceFetcherOptions
  readonly #inFlight = new Map<string, Promise<RenderedEvidence>>()
  readonly #queue: (() => void)[] = []
  #running = 0
  /** Requests answered `busy` since the start. */
  busyCount = 0

  constructor(options: EvidenceFetcherOptions) {
    this.#o = options
  }

  /** Connects the live findings of the detector (it starts after the fetcher). */
  attachFindings(findings: FindingsStore): void {
    this.#o = { ...this.#o, findings }
  }

  /** The live finding of this id, or `undefined`. */
  live(findingId: string): ReturnType<FindingsStore['get']> {
    return this.#o.findings?.get(findingId)
  }

  /** The recipe of a historical finding of this point, or `undefined`. */
  recipe(findingId: string): FindingRecipe | undefined {
    return this.#o.recipes.get(findingId)
  }

  get running(): number { return this.#running }
  get queued(): number { return this.#queue.length }

  /** True when the id is a historical finding of this point. */
  knows(findingId: string): boolean {
    return this.#o.recipes.has(findingId)
  }

  /**
   * Runs one `evidence.fetch` command. `upload` queues the file on the evidence uploader of the running edge; `null`
   * (no cloud URL) answers `unsupported`. This method never calls `upload`: an `ok` outcome carries it in
   * `afterResponse`, and the command handler runs it once the response is published.
   */
  async fetch(request: EvidenceFetchRequest, upload: ((job: UploadRequest) => void) | null): Promise<CommandOutcome> {
    if (upload === null) return rejected('unsupported', 'no cloud URL on this edge')
    const live = this.#o.findings?.get(request.findingId)
    if (live !== undefined) {
      const path = this.#o.findings?.evidencePath(request.findingId, request.kind) ?? null
      if (path === null) return live.status === 'open' ? rejected('busy', 'evidence is being recorded') : rejected('not_found', 'evidence not available')
      const { sha256, bytes } = await hashFile(path)
      const job: UploadRequest = { findingId: request.findingId, kind: request.kind, path, sha256, bytes }
      return { ...ok(request.kind, { path, sha256, bytes, frame: live.frame, boxes: live.boxes, ...(request.kind === 'clip' ? { durationMs: CLIP_SECONDS * 1000 } : {}) }), afterResponse: () => upload(job) }
    }
    const recipe = this.#o.recipes.get(request.findingId)
    if (recipe === undefined) return rejected('not_found', 'finding not found')
    let rendered: RenderedEvidence
    try {
      const pending = this.render(recipe, request.kind)
      if (pending === null) {
        this.busyCount++
        return rejected('busy', 'too many evidence renders')
      }
      rendered = await pending
    }
    catch (error) {
      if (error instanceof EvidenceNotFoundError) return rejected('not_found', 'no episode for this finding')
      this.#o.log.error('evidence render failed', { kind: request.kind, error: error instanceof Error ? error.name : 'unknown' })
      return { status: 'failed', errorCode: 'internal', result: null, reason: 'render failed' }
    }
    const job: UploadRequest = { findingId: request.findingId, kind: request.kind, path: rendered.path, sha256: rendered.sha256, bytes: rendered.bytes }
    return { ...ok(request.kind, rendered), afterResponse: () => upload(job) }
  }

  /**
   * Renders the file of a recipe within the bounds. `null` when the queue is full. A request for a file that is
   * already being drawn shares that render. Also used by the truth route of the control API.
   */
  render(recipe: FindingRecipe, kind: EvidenceFileKind): Promise<RenderedEvidence> | null {
    const key = `${recipe.findingId}/${kind}`
    const existing = this.#inFlight.get(key)
    if (existing !== undefined) return existing
    const max = this.#o.maxRunning ?? MAX_RUNNING_RENDERS
    if (this.#running >= max && this.#queue.length >= (this.#o.maxQueued ?? MAX_QUEUED_RENDERS)) return null
    const task = new Promise<RenderedEvidence>((resolve, reject) => {
      const run = (): void => {
        this.#running++
        this.#o.render(recipe, kind).then(resolve, reject).finally(() => {
          this.#running--
          this.#inFlight.delete(key)
          this.#queue.shift()?.()
        })
      }
      if (this.#running < max) run()
      else this.#queue.push(run)
    })
    this.#inFlight.set(key, task)
    return task
  }
}

function ok(kind: EvidenceFileKind, file: Omit<RenderedEvidence, 'path'> & { path?: string }): CommandOutcome {
  const result = {
    kind,
    sha256: file.sha256,
    bytes: file.bytes,
    ...(kind === 'clip' ? { durationMs: file.durationMs ?? CLIP_SECONDS * 1000 } : {}),
    frame: file.frame,
    boxes: file.boxes.slice(0, 20),
  }
  return { status: 'ok', errorCode: null, reason: null, result }
}

export async function hashFile(path: string): Promise<{ sha256: string, bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer
    hash.update(buffer)
    bytes += buffer.length
  }
  return { sha256: hash.digest('hex'), bytes }
}
