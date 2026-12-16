/**
 * Ground truth of the coded streams (`/raw/<camera>?code=1`), for the test double of the real edge. While a coded
 * stream of a camera is open, the truth of every rendered frame of that camera is kept, by tick, for 5 min at most.
 * A polling client (`GET /truth/<camera>/latest`) keeps the camera recorded on a lease of 10 s and reads the newest
 * frame, with no coded stream.
 *
 * Privacy: the actor id of the world never leaves this module. A person gets a `track`, a small integer given on
 * first sight, stable for the run of the simulation and cleared on a reset. The output has no other identifier.
 */
import { annotate } from '../render/annotate.ts'
import { projectWithPose } from '../render/camera.ts'
import type { RenderTarget } from '../render/target.ts'
import type { CameraFeeds } from '../runtime/feeds.ts'
import type { Point2 } from '../scenario/schema.ts'
import type { Camera } from '../world/types.ts'
import type { World } from '../world/world.ts'

/** 5 min at 15 frames per second. */
export const TRUTH_MAX_FRAMES = 4500
/** The history of a camera stays this long after its last coded stream closes (the encoder can reconnect). */
export const TRUTH_GRACE_MS = 30_000
/** `GET /truth/<camera>/latest` keeps the camera recorded this long after its last call. */
export const TRUTH_LATEST_LEASE_MS = 10_000
/** Height of the head center above the ground (meters) and radius that holds the head and the helmet (see `people.ts`). */
const HEAD_CENTER_M = 1.66
const HEAD_RADIUS_M = 0.2
const HEAD_PAD = 1.15
/** A head box with fewer visible pixels of the person is reported as null. */
const HEAD_MIN_VISIBLE_PX = 4
/** Upper bound of the track aliases of one camera. Over it, the map starts again (aliases stay unique). */
const MAX_TRACKS = 4096
/** Zone edges are cut in steps of this length (meters) before the projection: the panorama is not linear. */
const ZONE_STEP_M = 1

type Box = [number, number, number, number]

export interface TruthPerson {
  track: number
  /** Normalized [x, y, width, height] of the visible pixels; x and y at the top left. */
  box: Box
  /** Normalized box of the head, or null when it does not project or is almost hidden. */
  head: Box | null
  /** Position on the ground in the local frame of the world, meters [x, y], rounded to 0.1 m. */
  ground: [number, number]
  helmet: boolean
  vest: boolean
  phone: boolean
  visiblePx: number
}

export interface TruthFrame {
  cameraId: string
  tick: number
  frame: { width: number, height: number }
  persons: TruthPerson[]
}

const r1 = (v: number): number => Math.round(v * 10) / 10
const r5 = (v: number): number => Math.round(v * 1e5) / 1e5
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** Pixel box of the head of a person, clipped to the frame, or null. */
function headBox(target: RenderTarget, camera: Readonly<Camera>, actorId: number, x: number, y: number, ground: number): Box | null {
  const { width, height, ids } = target
  const zc = ground + HEAD_CENTER_M
  const center = projectWithPose(camera, width, height, x, y, zc)
  const top = projectWithPose(camera, width, height, x, y, zc + HEAD_RADIUS_M)
  const bottom = projectWithPose(camera, width, height, x, y, zc - HEAD_RADIUS_M)
  if (center === null || top === null || bottom === null) return null
  const half = (Math.abs(bottom.sy - top.sy) / 2) * HEAD_PAD
  const xa = Math.max(0, Math.floor(center.sx - half)), xb = Math.min(width, Math.ceil(center.sx + half))
  const ya = Math.max(0, Math.floor(center.sy - half)), yb = Math.min(height, Math.ceil(center.sy + half))
  if (xb <= xa || yb <= ya) return null
  let seen = 0
  for (let py = ya; py < yb && seen < HEAD_MIN_VISIBLE_PX; py++) {
    for (let px = xa; px < xb; px++) if (ids[py * width + px] === actorId && ++seen >= HEAD_MIN_VISIBLE_PX) break
  }
  return seen >= HEAD_MIN_VISIBLE_PX ? [xa, ya, xb - xa, yb - ya] : null
}

const normalize = (b: Box, width: number, height: number): Box => [r5(b[0] / width), r5(b[1] / height), r5(b[2] / width), r5(b[3] / height)]

/**
 * Truth of one rendered frame. `trackOf` turns an actor id into its alias. Vehicles are left out: only persons
 * with at least 1 visible pixel.
 */
export function frameTruth(target: RenderTarget, world: World, cameraId: string, trackOf: (actorId: number) => number): TruthFrame {
  const { width, height } = target
  const camera = world.getCamera(cameraId)
  const persons = new Map(world.persons.map(p => [p.id, p]))
  const out: TruthPerson[] = []
  for (const a of annotate(target)) {
    const p = persons.get(a.id)
    if (p === undefined || a.visiblePx < 1) continue
    const head = camera === undefined ? null : headBox(target, camera, a.id, p.x, p.y, world.heightAt(p.x, p.y))
    out.push({
      track: trackOf(a.id),
      box: normalize(a.bbox, width, height),
      head: head === null ? null : normalize(head, width, height),
      ground: [r1(p.x), r1(p.y)],
      helmet: p.helmet,
      vest: p.vest,
      phone: p.phone,
      visiblePx: a.visiblePx,
    })
  }
  out.sort((a, b) => a.track - b.track)
  return { cameraId, tick: world.tick, frame: { width, height }, persons: out }
}

interface CameraState {
  feeds: CameraFeeds
  refs: number
  /** Key: tick mod 65536. Insertion order = tick order. */
  history: Map<number, TruthFrame>
  tracks: Map<number, number>
  nextTrack: number
  /** Newest frame recorded. */
  newest: TruthFrame | null
  unsubscribe: (() => void) | null
  grace: ReturnType<typeof setTimeout> | null
}

export interface TruthRecorderOptions {
  maxFrames?: number
  graceMs?: number
  latestLeaseMs?: number
}

/** Keeps the truth of the cameras that have a coded stream open. Bounded: `maxFrames` per camera. */
export class TruthRecorder {
  readonly #maxFrames: number
  readonly #graceMs: number
  readonly #leaseMs: number
  readonly #leases = new Map<string, { release: () => void, timer: ReturnType<typeof setTimeout> }>()
  readonly #cameras = new Map<string, CameraState>()
  readonly #offResets = new Map<CameraFeeds, () => void>()

  constructor(options: TruthRecorderOptions = {}) {
    this.#maxFrames = options.maxFrames ?? TRUTH_MAX_FRAMES
    this.#graceMs = options.graceMs ?? TRUTH_GRACE_MS
    this.#leaseMs = options.latestLeaseMs ?? TRUTH_LATEST_LEASE_MS
  }

  /** Starts (or joins) the recording of a camera. Returns the function that leaves it. */
  acquire(cameraId: string, feeds: CameraFeeds): () => void {
    let state = this.#cameras.get(cameraId)
    if (state === undefined || state.feeds !== feeds) {
      state?.unsubscribe?.()
      if (state?.grace) clearTimeout(state.grace)
      state = { feeds, refs: 0, history: new Map(), tracks: new Map(), nextTrack: 1, newest: null, unsubscribe: null, grace: null }
      this.#cameras.set(cameraId, state)
    }
    if (!this.#offResets.has(feeds)) this.#offResets.set(feeds, feeds.onReset(() => this.#onReset(feeds)))
    const s = state
    if (s.grace) {
      clearTimeout(s.grace)
      s.grace = null
    }
    s.refs++
    s.unsubscribe ??= feeds.subscribe(cameraId, (target, world, renderedTick) => this.#record(cameraId, s, target, world, renderedTick))
    let released = false
    return () => {
      if (released) return
      released = true
      s.refs--
      if (s.refs > 0) return
      s.unsubscribe?.()
      s.unsubscribe = null
      s.grace = setTimeout(() => {
        s.grace = null
        if (s.refs === 0) {
          s.history.clear()
          s.newest = null
        }
      }, this.#graceMs)
      s.grace.unref()
    }
  }

  /**
   * Keeps a camera recorded on a lease: each call joins (or renews) the recording, and the lease ends when no call
   * arrived for `latestLeaseMs`. It counts as 1 reference, next to the coded streams.
   */
  lease(cameraId: string, feeds: CameraFeeds): void {
    const old = this.#leases.get(cameraId)
    if (old !== undefined) {
      clearTimeout(old.timer)
      // A new world (feeds) needs a new recording.
      if (this.#cameras.get(cameraId)?.feeds !== feeds) {
        old.release()
        this.#leases.delete(cameraId)
      }
    }
    const current = this.#leases.get(cameraId)
    const release = current?.release ?? this.acquire(cameraId, feeds)
    const timer = setTimeout(() => {
      this.#leases.delete(cameraId)
      release()
    }, this.#leaseMs)
    timer.unref()
    this.#leases.set(cameraId, { release, timer })
  }

  /** The newest frame recorded for a camera, or undefined when none was rendered yet. */
  latest(cameraId: string): TruthFrame | undefined {
    return this.#cameras.get(cameraId)?.newest ?? undefined
  }

  /** The truth of the frame coded with `tick16` (tick mod 65536), or undefined. */
  lookup(cameraId: string, tick16: number): TruthFrame | undefined {
    return this.#cameras.get(cameraId)?.history.get(tick16)
  }

  /** Number of frames kept for a camera (tests). */
  size(cameraId: string): number {
    return this.#cameras.get(cameraId)?.history.size ?? 0
  }

  /** Number of track aliases given for a camera (tests). */
  trackCount(cameraId: string): number {
    return this.#cameras.get(cameraId)?.tracks.size ?? 0
  }

  close(): void {
    for (const l of this.#leases.values()) clearTimeout(l.timer)
    this.#leases.clear()
    for (const s of this.#cameras.values()) {
      s.unsubscribe?.()
      if (s.grace) clearTimeout(s.grace)
    }
    for (const off of this.#offResets.values()) off()
    this.#cameras.clear()
    this.#offResets.clear()
  }

  #record(cameraId: string, s: CameraState, target: RenderTarget, world: World, renderedTick: number): void {
    // A repeated frame (freeze, slow) keeps the truth of its render tick: it is already kept, or it was rendered
    // before the recording started and has none.
    if (renderedTick !== world.tick) return
    const key = renderedTick % 65536
    if (s.history.get(key)?.tick === renderedTick) return
    const trackOf = (actorId: number): number => {
      let track = s.tracks.get(actorId)
      if (track === undefined) {
        if (s.tracks.size >= MAX_TRACKS) s.tracks.clear()
        track = s.nextTrack++
        s.tracks.set(actorId, track)
      }
      return track
    }
    s.history.delete(key)
    const truth = frameTruth(target, world, cameraId, trackOf)
    s.history.set(key, truth)
    s.newest = truth
    for (const [k, frame] of s.history) {
      if (s.history.size <= this.#maxFrames && frame.tick > renderedTick - this.#maxFrames) break
      s.history.delete(k)
    }
  }

  #onReset(feeds: CameraFeeds): void {
    for (const s of this.#cameras.values()) {
      if (s.feeds !== feeds) continue
      s.history.clear()
      s.newest = null
      s.tracks.clear()
      s.nextTrack = 1
    }
  }
}

export interface ZoneView {
  id: string
  contractId: string | null
  kind: 'exclusion' | 'no_phone'
  polygon: [number, number][]
}

/** True when the camera cannot move: its pan, tilt and zoom limits hold one pose. */
export function isFixedCamera(camera: Readonly<Camera>): boolean {
  const l = camera.limits
  return l.panMin === l.panMax && l.tiltMin === l.tiltMax && l.hfovMin === l.hfovMax
}

/**
 * The `exclusion` and `no_phone` zones of the world in normalized image coordinates of a fixed camera. Each edge is
 * cut in steps of 1 m or less; each point is projected at the ground height under it (`world.heightAt`, the height
 * the persons stand on). Points that do not project are dropped, the rest is clamped to 0..1; a zone with fewer
 * than 3 distinct points left is dropped.
 */
export function zonesInView(world: World, camera: Readonly<Camera>, width: number, height: number): ZoneView[] {
  const out: ZoneView[] = []
  for (const zone of world.zones) {
    if (zone.kind !== 'exclusion' && zone.kind !== 'no_phone') continue
    const points: [number, number][] = []
    const push = ([x, y]: Point2): void => {
      const p = projectWithPose(camera, width, height, x, y, world.heightAt(x, y))
      if (p === null || !Number.isFinite(p.sx) || !Number.isFinite(p.sy)) return
      const q: [number, number] = [r5(clamp01(p.sx / width)), r5(clamp01(p.sy / height))]
      const last = points[points.length - 1]
      if (last === undefined || last[0] !== q[0] || last[1] !== q[1]) points.push(q)
    }
    const poly = zone.polygon
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length] ?? a
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / ZONE_STEP_M))
      for (let k = 0; k < steps; k++) push([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps])
    })
    const first = points[0], last = points[points.length - 1]
    if (points.length > 1 && first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]) points.pop()
    if (new Set(points.map(p => `${p[0]},${p[1]}`)).size < 3) continue
    const contractId = world.zoneConfigs.find(c => c.id === zone.id)?.contractId ?? null
    out.push({ id: zone.id, contractId, kind: zone.kind, polygon: points })
  }
  return out
}
