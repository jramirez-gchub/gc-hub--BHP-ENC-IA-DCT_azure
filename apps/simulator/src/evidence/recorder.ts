/**
 * Evidence of a finding: a JPEG of the first frame and an H.264 clip of the next 6 s of the camera.
 * At most 2 clips are recorded at once. A finding that finds no free slot gets the thumbnail only.
 * Files are written under a temporary name and renamed when complete.
 */
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { CameraFeeds } from '../runtime/feeds.ts'
import type { Logger } from '../runtime/context.ts'
import { spawnProcess } from './spawner.ts'
import type { EncoderProcess, ExitResult, Spawner } from './spawner.ts'

export type EvidenceKind = 'thumbnail' | 'clip'

export const CLIP_FPS = 15
export const CLIP_SECONDS = 6
export const MAX_CONCURRENT_CLIPS = 2
const MAX_CONCURRENT_THUMBNAILS = 2
/**
 * Threads of the H.264 encoder of a clip. Without it libx264 starts 1.5 threads per CPU core and keeps frames for each
 * of them: on a host with 20 cores one clip of 1280x720 takes 325 MB, with 2 threads 153 MB, in the same time
 * (measured, 90 frames). 2 clips and the snapshots of one period then went over the memory limit of the container.
 */
export const CLIP_ENCODER_THREADS = ['-threads', '2'] as const
const MAX_QUEUED_THUMBNAILS = 8
const MAX_PENDING_FRAMES = 15
/** Wall-clock limit of a recording from its first frame. A paused simulation stops the frames. */
const CLIP_TIMEOUT_MS = 30_000
const ENCODER_EXIT_TIMEOUT_MS = 10_000

export interface EvidenceOptions {
  feeds: CameraFeeds
  ffmpegPath: string
  /** Folder of the files, normally `<dataDir>/evidence`. */
  dir: string
  log: Logger
  spawn?: Spawner
}

export interface EvidenceRecorder {
  /**
   * Starts the evidence of a finding. `onReady` runs once per file that gets complete.
   * Returns what will be produced: `clip` (thumbnail and clip), `thumbnail` (no free recording slot) or
   * `none` (ffmpeg is missing).
   */
  start(id: string, cameraId: string, onReady: (kind: EvidenceKind) => void): 'clip' | 'thumbnail' | 'none'
  /** Stops a running clip of the finding. Files that are complete stay. */
  cancel(id: string): void
  /** Stops the finding recording and deletes its files. */
  remove(id: string): void
  /** Absolute path, only when the file is complete. */
  path(id: string, kind: EvidenceKind): string | null
  /** Number of clips that are recording now. */
  readonly activeClips: number
  dispose(): void
}

interface Job {
  id: string
  cameraId: string
  wantClip: boolean
  onReady: (kind: EvidenceKind) => void
  unsubscribe: (() => void) | null
  first: boolean
  proc: EncoderProcess | null
  /** Frames accepted for the clip (written or queued). */
  accepted: number
  /** Copies of frames that wait for the encoder. */
  pending: Uint8Array[]
  blocked: boolean
  ending: boolean
  cancelled: boolean
  timer: ReturnType<typeof setTimeout> | null
}

interface ThumbJob {
  id: string
  frame: Uint8Array
  onReady: (kind: EvidenceKind) => void
}

export function createEvidenceRecorder(options: EvidenceOptions): EvidenceRecorder {
  const { feeds, ffmpegPath, dir, log } = options
  const spawn = options.spawn ?? spawnProcess
  const width = feeds.width
  const height = feeds.height
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.tmp')) rmSync(join(dir, name), { force: true })
  }

  const done = new Map<string, { thumbnail: boolean, clip: boolean }>()
  const jobs = new Map<string, Job>()
  const thumbQueue: ThumbJob[] = []
  const thumbProcs = new Map<string, { proc: EncoderProcess, timer: ReturnType<typeof setTimeout> }>()
  const removed = new Set<string>()
  let unavailable = false
  let clipCount = 0
  let disposed = false

  const finalPath = (id: string, kind: EvidenceKind): string => join(dir, `${id}.${kind === 'clip' ? 'mp4' : 'jpg'}`)
  const tmpPath = (id: string, kind: EvidenceKind): string => `${finalPath(id, kind)}.tmp`

  const input = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`]

  function missing(result: ExitResult): boolean {
    if (result.error?.code !== 'ENOENT') return false
    if (!unavailable) {
      unavailable = true
      log.warn('ffmpeg not found: findings have no evidence', { ffmpegPath })
    }
    return true
  }

  function complete(id: string, kind: EvidenceKind, onReady: (kind: EvidenceKind) => void): void {
    if (removed.has(id) || disposed) {
      rmSync(tmpPath(id, kind), { force: true })
      return
    }
    try {
      renameSync(tmpPath(id, kind), finalPath(id, kind))
    }
    catch {
      log.warn('evidence file could not be completed', { kind })
      return
    }
    const entry = done.get(id) ?? { thumbnail: false, clip: false }
    entry[kind] = true
    done.set(id, entry)
    try {
      onReady(kind)
    }
    catch (error) {
      log.error('evidence listener failed', { error: error instanceof Error ? error.message : 'unknown' })
    }
  }

  // ---- thumbnails ---------------------------------------------------------------------------

  function pumpThumbs(): void {
    while (!disposed && thumbProcs.size < MAX_CONCURRENT_THUMBNAILS && thumbQueue.length > 0) {
      const job = thumbQueue.shift()
      if (!job) break
      if (removed.has(job.id)) continue
      runThumb(job)
    }
  }

  function runThumb(job: ThumbJob): void {
    const args = [...input, '-framerate', '1', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', '-y', tmpPath(job.id, 'thumbnail')]
    const proc = spawn(ffmpegPath, args)
    const key = job.id
    const timer = setTimeout(() => proc.kill(), ENCODER_EXIT_TIMEOUT_MS)
    thumbProcs.set(key, { proc, timer })
    proc.onExit(result => {
      clearTimeout(timer)
      thumbProcs.delete(key)
      if (result.code === 0 && !result.error) complete(job.id, 'thumbnail', job.onReady)
      else {
        rmSync(tmpPath(job.id, 'thumbnail'), { force: true })
        if (!missing(result) && !disposed) log.warn('thumbnail encoder failed', { code: result.code })
      }
      pumpThumbs()
    })
    proc.write(job.frame)
    proc.end()
  }

  function queueThumb(job: ThumbJob): void {
    if (thumbQueue.length >= MAX_QUEUED_THUMBNAILS) {
      log.warn('thumbnail queue is full: finding without thumbnail')
      return
    }
    thumbQueue.push(job)
    pumpThumbs()
  }

  // ---- clips --------------------------------------------------------------------------------

  function stopJob(job: Job, killProc: boolean): void {
    job.unsubscribe?.()
    job.unsubscribe = null
    if (jobs.get(job.id) === job) jobs.delete(job.id)
    if (job.wantClip && job.proc === null && !job.ending) releaseSlot(job)
    if (killProc && job.proc && !job.ending) {
      job.ending = true
      job.proc.kill()
    }
  }

  function releaseSlot(job: Job): void {
    if (!job.wantClip) return
    job.wantClip = false
    clipCount--
  }

  function startClip(job: Job): void {
    const args = [
      ...input, '-framerate', String(CLIP_FPS), '-i', 'pipe:0', '-an',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-bf', '0', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
      ...CLIP_ENCODER_THREADS, '-g', String(CLIP_FPS), '-r', String(CLIP_FPS), '-movflags', '+faststart', '-f', 'mp4', '-y', tmpPath(job.id, 'clip'),
    ]
    const proc = spawn(ffmpegPath, args)
    job.proc = proc
    job.timer = setTimeout(() => {
      // The encoder did not finish in time: discard the clip.
      job.cancelled = true
      stopJob(job, false)
      proc.kill()
    }, CLIP_TIMEOUT_MS)
    proc.onExit(result => {
      if (job.timer) clearTimeout(job.timer)
      job.timer = null
      stopJob(job, false)
      releaseSlot(job)
      const ok = result.code === 0 && !result.error && !job.cancelled && job.accepted > 0
      if (ok) complete(job.id, 'clip', job.onReady)
      else {
        rmSync(tmpPath(job.id, 'clip'), { force: true })
        if (!missing(result) && !job.cancelled && !disposed) log.warn('clip encoder failed', { code: result.code })
      }
    })
  }

  /** Writes queued frames until the encoder asks to wait. Ends the input when all frames are written. */
  function pump(job: Job): void {
    const proc = job.proc
    if (!proc || job.ending || job.cancelled) return
    while (!job.blocked && job.pending.length > 0) {
      const frame = job.pending.shift()
      if (!frame) break
      if (!proc.write(frame)) {
        job.blocked = true
        proc.onDrain(() => {
          job.blocked = false
          pump(job)
        })
      }
    }
    if (job.accepted >= CLIP_FPS * CLIP_SECONDS && job.pending.length === 0 && !job.blocked) {
      job.ending = true
      if (job.timer) clearTimeout(job.timer)
      job.timer = setTimeout(() => proc.kill(), ENCODER_EXIT_TIMEOUT_MS)
      proc.end()
    }
  }

  function onFrame(job: Job, rgba: Uint8Array): void {
    if (job.first) {
      job.first = false
      queueThumb({ id: job.id, frame: rgba.slice(), onReady: job.onReady })
      if (!job.wantClip) {
        stopJob(job, false)
        return
      }
      startClip(job)
    }
    if (!job.proc || job.ending || job.accepted >= CLIP_FPS * CLIP_SECONDS) return
    // A slow encoder gets a short queue. Beyond it the frame is dropped (the clip gets shorter).
    if (job.pending.length < MAX_PENDING_FRAMES) {
      job.pending.push(rgba.slice())
      job.accepted++
    }
    if (job.accepted >= CLIP_FPS * CLIP_SECONDS) {
      job.unsubscribe?.()
      job.unsubscribe = null
    }
    pump(job)
  }

  return {
    start(id, cameraId, onReady) {
      if (unavailable || disposed) return 'none'
      const wantClip = clipCount < MAX_CONCURRENT_CLIPS
      if (wantClip) clipCount++
      const job: Job = {
        id, cameraId, wantClip, onReady, unsubscribe: null, first: true, proc: null, accepted: 0, pending: [],
        blocked: false, ending: false, cancelled: false, timer: null,
      }
      jobs.set(id, job)
      job.unsubscribe = feeds.subscribe(cameraId, frame => onFrame(job, frame.rgba))
      if (!wantClip) log.warn('recording slots are full: finding with thumbnail only', { limit: MAX_CONCURRENT_CLIPS })
      return wantClip ? 'clip' : 'thumbnail'
    },
    cancel(id) {
      const job = jobs.get(id)
      if (!job) return
      job.cancelled = true
      stopJob(job, true)
    },
    remove(id) {
      removed.add(id)
      this.cancel(id)
      thumbProcs.get(id)?.proc.kill()
      done.delete(id)
      for (const kind of ['thumbnail', 'clip'] as const) {
        rmSync(finalPath(id, kind), { force: true })
        rmSync(tmpPath(id, kind), { force: true })
      }
    },
    path(id, kind) {
      return done.get(id)?.[kind] ? finalPath(id, kind) : null
    },
    get activeClips() { return clipCount },
    dispose() {
      disposed = true
      thumbQueue.length = 0
      for (const job of [...jobs.values()]) {
        job.cancelled = true
        if (job.timer) clearTimeout(job.timer)
        stopJob(job, true)
        rmSync(tmpPath(job.id, 'clip'), { force: true })
      }
      for (const [id, entry] of thumbProcs) {
        clearTimeout(entry.timer)
        entry.proc.kill()
        rmSync(tmpPath(id, 'thumbnail'), { force: true })
      }
    },
  }
}
