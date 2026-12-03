/** Test helpers. Imported only by `*.spec.ts` files. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseScenario } from '../scenario/load.ts'
import type { CameraConfigInput, Scenario, ScenarioInput } from '../scenario/schema.ts'

export const P01_PATH = fileURLToPath(new URL('../../scenarios/p01-turno-normal.json', import.meta.url))

export function p01Json(): unknown {
  return JSON.parse(readFileSync(P01_PATH, 'utf8'))
}

export function p01(): Scenario {
  return parseScenario(p01Json())
}

export const P01_DEMO_PATH = fileURLToPath(new URL('../../scenarios/p01-demo-guiado.json', import.meta.url))

/** Guided demo: the same world as p01 with a timeline of incidents. */
export function p01Demo(): Scenario {
  return parseScenario(JSON.parse(readFileSync(P01_DEMO_PATH, 'utf8')))
}

export const SCENARIO_FILES = [
  'p01-demo-guiado', 'p01-e2e-rapido', 'p01-frente-carguio', 'p01-noche-polvo', 'p01-turno-normal', 'p02-camino-acarreo',
  'p03-acopio-sur', 'p04-plataforma-3',
] as const

/** Live worlds of the operating points P-02 to P-04 (Fase 10). Calm by default: no timeline. */
export const NEW_FRONT_FILES = ['p02-camino-acarreo', 'p03-acopio-sur', 'p04-plataforma-3'] as const

/** Any shipped scenario by its file name (without `.json`). */
export function shippedScenario(name: (typeof SCENARIO_FILES)[number]): Scenario {
  return parseScenario(JSON.parse(readFileSync(fileURLToPath(new URL(`../../scenarios/${name}.json`, import.meta.url)), 'utf8')))
}

export function testCamera(overrides: Partial<CameraConfigInput> = {}): CameraConfigInput {
  return {
    id: 'cam',
    label: 'TEST',
    x: 0,
    y: 0,
    height: 1.5,
    pan: 0,
    tilt: 0,
    hfov: 60,
    limits: { panMin: -90, panMax: 40, tiltMin: -10, tiltMax: 45, hfovMin: 10, hfovMax: 90 },
    maxSpeed: { pan: 30, tilt: 15, zoom: 10 },
    ...overrides,
  }
}

/** Flat 40 x 60 m world without clutter, one camera at the origin looking north. */
export function minimalInput(overrides: Partial<ScenarioInput> = {}): ScenarioInput {
  return {
    version: 1,
    id: 'test',
    title: 'Test',
    point: 'P-01',
    startTime: '2026-11-12T08:00:00-03:00',
    look: { name: 'day' },
    terrain: { extent: { minX: -20, maxX: 20, minY: -4, maxY: 56 } },
    cameras: [testCamera()],
    ...overrides,
  }
}

export function minimalScenario(overrides: Partial<ScenarioInput> = {}): Scenario {
  return parseScenario(minimalInput(overrides))
}
