import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { parseScenario } from '../scenario/load.ts'
import { minimalInput, testCamera } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { EVENT_GAP_FRAMES, MIN_EVENT_FRAMES, SidecarBuilder } from './sidecar.ts'
import type { Annotation } from '../render/annotate.ts'
import type { ScenarioInput } from '../scenario/schema.ts'

// The fields that the web app reads (apps/web/layers/ola1/server/utils/ola1-synthetic-evidence.ts), copied here.
const pixelBox = z.tuple([z.number(), z.number(), z.number().nonnegative(), z.number().nonnegative()])
const appSidecar = z.object({
  fps: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  events: z.array(z.object({ type: z.string().max(60), track_id: z.string().max(20), start_f: z.number().int(), end_f: z.number().int() })).max(200),
  frames_data: z.array(z.object({
    f: z.number().int(),
    objects: z.array(z.object({ id: z.string().max(20), cls: z.string().max(20), bbox: pixelBox, helmet: z.boolean().optional(), vest: z.boolean().optional() })).max(500),
  })).min(1).max(20_000),
})
const APP_TYPES = ['sin_casco', 'sin_chaleco', 'ingreso_zona_restringida', 'interaccion_persona_vehiculo', 'uso_celular_zona_prohibida', 'uso_celular']

const ann = (id: number, visiblePx = 500): Annotation => ({ id, bbox: [10, 20, 30, 80], visiblePx })

function world(input: Partial<ScenarioInput>): World {
  return new World(parseScenario(minimalInput({ cameras: [testCamera()], ...input })), 1)
}

describe('SidecarBuilder', () => {
  it('writes persons with their flags and vehicles without flags, with the ids of the track', () => {
    const w = world({
      persons: [{ id: 1, helmet: false, route: { points: [[0, 20]] } }, { id: 2, route: { points: [[4, 20]] } }],
      vehicles: [{ id: 11, kind: 'pickup', route: { points: [[8, 30]] } }],
    })
    const b = new SidecarBuilder(15, 1280, 720)
    b.addFrame(w, [ann(1), ann(2), ann(11)])
    const s = b.build()
    expect(s.frames_data[0]).toEqual({
      f: 0,
      objects: [
        { id: 'P1', cls: 'persona', bbox: [10, 20, 30, 80], helmet: false, vest: true },
        { id: 'P2', cls: 'persona', bbox: [10, 20, 30, 80], helmet: true, vest: true },
        { id: 'V11', cls: 'vehiculo', bbox: [10, 20, 30, 80] },
      ],
    })
    expect(s.fps).toBe(15)
    expect(appSidecar.safeParse(s).success).toBe(true)
  })

  it('drops an actor with too few visible pixels and gives it no event', () => {
    const w = world({ persons: [{ id: 1, helmet: false, route: { points: [[0, 20]] } }] })
    const b = new SidecarBuilder(15, 100, 100)
    for (let i = 0; i < 20; i++) b.addFrame(w, [ann(1, 5)])
    const s = b.build()
    expect(s.frames_data.every(f => f.objects.length === 0)).toBe(true)
    expect(s.events).toEqual([])
  })

  it('derives events from the detector rules with the type names of the app', () => {
    const w = world({
      persons: [
        { id: 1, helmet: false, vest: false, phone: true, route: { points: [[0, 20]] } },
        { id: 2, phone: true, route: { points: [[-10, 20]] } },
        { id: 3, route: { points: [[0, 40]] } },
      ],
      zones: [
        { id: 'excl', kind: 'exclusion', polygon: [[-3, 17], [3, 17], [3, 23], [-3, 23]] },
        { id: 'nophone', kind: 'no_phone', polygon: [[-3, 17], [3, 17], [3, 23], [-3, 23]] },
      ],
    })
    const b = new SidecarBuilder(15, 100, 100)
    for (let i = 0; i < 12; i++) b.addFrame(w, [ann(1), ann(2), ann(3)])
    const { events } = b.build()
    const pairs = events.map(e => `${e.type}:${e.track_id}`).sort()
    expect(pairs).toEqual([
      'ingreso_zona_restringida:P1', 'sin_casco:P1', 'sin_chaleco:P1', 'uso_celular:P2', 'uso_celular_zona_prohibida:P1',
    ])
    for (const e of events) {
      expect(APP_TYPES).toContain(e.type)
      expect([e.start_f, e.end_f]).toEqual([0, 11])
    }
  })

  it('keeps an event open over a short gap, splits it over a long gap and drops a short one', () => {
    const w = world({ persons: [{ id: 1, helmet: false, route: { points: [[0, 20]] } }] })
    const b = new SidecarBuilder(15, 100, 100)
    const seen = (n: number) => { for (let i = 0; i < n; i++) b.addFrame(w, [ann(1)]) }
    const hidden = (n: number) => { for (let i = 0; i < n; i++) b.addFrame(w, []) }
    seen(10) // frames 0-9
    hidden(EVENT_GAP_FRAMES) // 10-24, gap kept
    seen(10) // 25-34: same event
    hidden(EVENT_GAP_FRAMES + 5)
    seen(MIN_EVENT_FRAMES) // 55-62: new event
    hidden(40)
    seen(MIN_EVENT_FRAMES - 1) // too short
    const { events } = b.build()
    expect(events).toEqual([
      { type: 'sin_casco', track_id: 'P1', start_f: 0, end_f: 34 },
      { type: 'sin_casco', track_id: 'P1', start_f: 55, end_f: 62 },
    ])
  })

  it('counts a moving vehicle near a person as person-vehicle interaction', () => {
    const w = world({
      persons: [{ id: 1, route: { points: [[0, 20]] } }],
      vehicles: [{ id: 11, kind: 'pickup', route: { points: [[-6, 20], [6, 20]], loop: true }, speed: 3 }],
    })
    const b = new SidecarBuilder(15, 100, 100)
    for (let i = 0; i < 30; i++) {
      w.step()
      b.addFrame(w, [ann(1), ann(11)])
    }
    expect(b.build().events.map(e => e.type)).toContain('interaccion_persona_vehiculo')
  })
})
