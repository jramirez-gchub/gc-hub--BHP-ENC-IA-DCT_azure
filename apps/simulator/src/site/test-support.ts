/** Helpers of the site specs. Imported only by `*.spec.ts` files. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../config.ts'
import type { SimConfig } from '../config.ts'
import type { RenderEvidenceFn } from '../edge/evidence-fetch.ts'
import { loadFaena } from '../faena/load.ts'
import type { Faena } from '../faena/load.ts'
import type { Logger } from '../runtime/context.ts'
import { OperatingPoint } from './point.ts'
import type { PreparedSeed } from './seed.ts'

let cached: Promise<Faena> | null = null

/** The shipped site manifest with its 4 worlds (loaded once per test file). */
export function shippedFaena(): Promise<Faena> {
  cached ??= loadFaena()
  return cached
}

export function siteConfig(overrides: Record<string, string> = {}): SimConfig {
  const dir = mkdtempSync(join(tmpdir(), 'sim-site-'))
  return loadConfig({
    SIM_CONTROL_TOKEN: 'test-token-test-token-test-token',
    SIM_RAW_TOKEN: 'test-raw-test-raw-test-raw-xx',
    SIM_DATA_DIR: dir,
    SIM_WIDTH: '640',
    SIM_HEIGHT: '360',
    SIM_EDGE_CAMERA_MODE: 'world',
    ...overrides,
  })
}

export const noRender: RenderEvidenceFn = () => Promise.reject(new Error('no renderer in this test'))

export function emptySeed(): PreparedSeed {
  return { recipes: new Map(), batteryPct: new Map(), reused: false, now: '2026-11-10T15:00:00Z', counts: {} }
}

export function quietLog(): Logger & { lines: string[] } {
  const lines: string[] = []
  const push = (message: string): void => { lines.push(message) }
  return { lines, info: push, warn: push, error: push }
}

/** An operating point of the shipped site, without edge, ONVIF or timers. */
export async function makePoint(pointId: string, options: { config?: SimConfig, now?: () => number, render?: RenderEvidenceFn, battery?: number } = {}): Promise<OperatingPoint> {
  const faena = await shippedFaena()
  const point = faena.points.find(p => p.config.pointId === pointId)
  if (point?.scenario == null) throw new Error(`${pointId} is not an operating point`)
  return new OperatingPoint({
    config: options.config ?? siteConfig(),
    point,
    scenario: point.scenario,
    log: quietLog(),
    recipes: new Map(),
    renderEvidence: options.render ?? noRender,
    batteryStartPct: options.battery ?? null,
    now: options.now ?? (() => Date.parse('2026-11-10T15:00:00Z')),
  })
}

/** Every object key of a value, recursively (privacy checks). */
export function keysIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach(v => keysIn(v, out))
  else if (value !== null && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      out.push(key)
      keysIn(v, out)
    }
  }
  return out
}
