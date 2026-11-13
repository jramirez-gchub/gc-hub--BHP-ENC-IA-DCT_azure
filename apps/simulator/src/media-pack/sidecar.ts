/**
 * Annotation sidecar of a clip ("<base>.json"), in the format the web app reads (ola1-synthetic-evidence.ts):
 * `fps`, `width`, `height`, `events` and `frames_data` with the boxes of every frame in pixels.
 * Events use the synthetic type names of the app. They come from the detector rules on the world state.
 */
import { evaluateRules } from '../detector/rules.ts'
import type { FindingType } from '../runtime/context.ts'
import type { Annotation } from '../render/annotate.ts'
import type { World } from '../world/world.ts'

export interface SidecarObject {
  id: string
  cls: 'persona' | 'vehiculo'
  bbox: [number, number, number, number]
  helmet?: boolean
  vest?: boolean
}

export interface SidecarEvent {
  type: FindingType
  track_id: string
  start_f: number
  end_f: number
}

export interface Sidecar {
  fps: number
  width: number
  height: number
  events: SidecarEvent[]
  frames_data: { f: number, objects: SidecarObject[] }[]
}

/** An actor with fewer visible pixels than this is not in the sidecar (a sliver behind an obstacle). */
export const MIN_VISIBLE_PX = 30
/** An event stays open across a gap of up to this many hidden frames (a person hidden for a moment). */
export const EVENT_GAP_FRAMES = 15
/** An event shorter than this is dropped. */
export const MIN_EVENT_FRAMES = 8
const MAX_EVENTS = 200

export const personTrack = (id: number): string => `P${id}`
export const vehicleTrack = (id: number): string => `V${id}`

/** Collects the frames of a clip and builds the sidecar at the end. */
export class SidecarBuilder {
  readonly #fps: number
  readonly #width: number
  readonly #height: number
  readonly #frames: Sidecar['frames_data'] = []
  readonly #open = new Map<string, { type: FindingType, track: string, start: number, last: number }>()
  readonly #events: SidecarEvent[] = []

  constructor(fps: number, width: number, height: number) {
    this.#fps = fps
    this.#width = width
    this.#height = height
  }

  get frameCount(): number { return this.#frames.length }

  /** Adds the frame that the world shows now. `annotations` come from `annotate()` on the rendered frame. */
  addFrame(world: World, annotations: readonly Annotation[]): void {
    const f = this.#frames.length
    const persons = new Map(world.persons.map(p => [p.id, p]))
    const vehicles = new Map(world.vehicles.map(v => [v.id, v]))
    const visible = new Set<number>()
    const objects: SidecarObject[] = []
    for (const a of annotations) {
      if (a.visiblePx < MIN_VISIBLE_PX) continue
      const person = persons.get(a.id)
      if (person) {
        visible.add(a.id)
        objects.push({ id: personTrack(a.id), cls: 'persona', bbox: a.bbox, helmet: person.helmet, vest: person.vest })
      } else if (vehicles.has(a.id)) {
        objects.push({ id: vehicleTrack(a.id), cls: 'vehiculo', bbox: a.bbox })
      }
    }
    this.#frames.push({ f, objects })
    // Only the persons that the camera shows can have an event in the clip.
    for (const c of evaluateRules(world)) {
      if (!visible.has(c.personId)) continue
      const track = personTrack(c.personId)
      const key = `${c.type}|${track}`
      const open = this.#open.get(key)
      if (open && f - open.last - 1 <= EVENT_GAP_FRAMES) open.last = f
      else {
        if (open) this.#close(open)
        this.#open.set(key, { type: c.type, track, start: f, last: f })
      }
    }
  }

  #close(e: { type: FindingType, track: string, start: number, last: number }): void {
    if (e.last - e.start + 1 >= MIN_EVENT_FRAMES) this.#events.push({ type: e.type, track_id: e.track, start_f: e.start, end_f: e.last })
  }

  build(): Sidecar {
    const events = [...this.#events]
    for (const e of this.#open.values()) if (e.last - e.start + 1 >= MIN_EVENT_FRAMES) events.push({ type: e.type, track_id: e.track, start_f: e.start, end_f: e.last })
    events.sort((a, b) => a.start_f - b.start_f || a.track_id.localeCompare(b.track_id) || a.type.localeCompare(b.type))
    return { fps: this.#fps, width: this.#width, height: this.#height, events: events.slice(0, MAX_EVENTS), frames_data: this.#frames }
  }
}
