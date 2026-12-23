/**
 * Loads the site manifest and the scenario of every operating point, and checks that both agree:
 * the scenario is of the point, it has the 5 cameras of the layout, every zone carries its contract metadata and
 * the statistical profile lists exactly the zones of the scenario.
 */
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadScenarioFile } from '../scenario/load.ts'
import type { Scenario } from '../scenario/schema.ts'
import { faenaSchema } from './schema.ts'
import type { FaenaManifest, FaenaPoint } from './schema.ts'
import { HOUR_MS, localDayAt } from './time.ts'

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DEFAULT_FAENA_PATH = resolve(PACKAGE_DIR, 'faena/faena.json')
export const DEFAULT_SCENARIOS_DIR = resolve(PACKAGE_DIR, 'scenarios')
export const MAX_FAENA_BYTES = 256 * 1024
/** Local hour of the activation of a point. */
export const ACTIVATION_HOUR = 9

export class FaenaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FaenaError'
  }
}

/** A point of the site with its live world (`null` when it is not activated). */
export interface SitePoint {
  readonly config: FaenaPoint
  readonly scenario: Scenario | null
}

export interface Faena {
  readonly manifest: FaenaManifest
  readonly points: readonly SitePoint[]
}

/** Simulator camera id of a contract camera code, for example `P-02` and `PTZ-1` give `p02-ptz1`. */
export function simCameraId(pointId: string, code: string): string {
  return `p${pointId.slice(2)}-${code.toLowerCase().replace('-', '')}`
}

/** Contract camera id of a simulator camera id of the point, for example `p02-pan1` gives `P-02-PAN-1`. */
export function contractCameraId(pointId: string, simId: string): string {
  const code = simId.slice(4)
  return `${pointId}-${code.slice(0, 3).toUpperCase()}-${code.slice(3)}`
}

/** The 5 simulator camera ids every operating point must have: 2 panoramic (back to back) and 3 PTZ. */
export function requiredCameraIds(pointId: string): string[] {
  return ['PAN-1', 'PAN-2', 'PTZ-1', 'PTZ-2', 'PTZ-3'].map(code => simCameraId(pointId, code))
}

/**
 * Activation instant of an operating point: 09:00 local time, `activatedDaysAgo` calendar days before `now`,
 * never after `now`. `null` for a point that is not activated.
 */
export function activationTime(point: FaenaPoint, now: number): number | null {
  if (point.activation !== 'operating' || point.activatedDaysAgo === null) return null
  return Math.min(localDayAt(now, -point.activatedDaysAgo, ACTIVATION_HOUR), now - HOUR_MS)
}

/** Validates an already parsed manifest and its scenarios. Throws `FaenaError`. */
export function checkFaena(manifest: FaenaManifest, scenarios: ReadonlyMap<string, Scenario>): Faena {
  const points = manifest.points.map((config): SitePoint => {
    if (config.scenario === null) return { config, scenario: null }
    const scenario = scenarios.get(config.scenario)
    if (scenario === undefined) throw new FaenaError(`${config.pointId}: scenario ${config.scenario} is missing`)
    if (scenario.point !== config.pointId) throw new FaenaError(`${config.pointId}: scenario ${scenario.id} is of ${scenario.point}`)
    const cameraIds = new Set(scenario.cameras.map(camera => camera.id))
    for (const id of requiredCameraIds(config.pointId)) {
      if (!cameraIds.has(id)) throw new FaenaError(`${config.pointId}: scenario ${scenario.id} has no camera ${id}`)
    }
    const zoneIds = new Set<string>()
    for (const zone of scenario.zones) {
      if (zone.contractId === undefined || zone.contract === undefined) {
        throw new FaenaError(`${config.pointId}: zone ${zone.id} has no contract metadata`)
      }
      zoneIds.add(zone.contractId)
    }
    const profiled = new Set(Object.keys(config.profile?.zones ?? {}))
    const missing = [...zoneIds].filter(id => !profiled.has(id))
    const extra = [...profiled].filter(id => !zoneIds.has(id))
    if (missing.length > 0 || extra.length > 0) {
      throw new FaenaError(`${config.pointId}: profile zones differ from the scenario zones (missing ${missing.join(',') || '-'}, extra ${extra.join(',') || '-'})`)
    }
    return { config, scenario }
  })
  return { manifest, points }
}

/** Reads, size-checks and validates the manifest, then loads the scenario of every operating point. */
export async function loadFaena(path: string = DEFAULT_FAENA_PATH, scenariosDir: string = DEFAULT_SCENARIOS_DIR): Promise<Faena> {
  const info = await stat(path)
  if (!info.isFile() || info.size > MAX_FAENA_BYTES) throw new FaenaError('faena manifest is not a file or is too large')
  let json: unknown
  try {
    json = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    throw new FaenaError('faena manifest is not valid JSON')
  }
  const parsed = faenaSchema.safeParse(json)
  if (!parsed.success) {
    throw new FaenaError(`invalid faena manifest: ${parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')}`)
  }
  const scenarios = new Map<string, Scenario>()
  for (const point of parsed.data.points) {
    // The file name comes from the validated manifest (a bare name, no path), never from a request.
    if (point.scenario !== null) scenarios.set(point.scenario, await loadScenarioFile(resolve(scenariosDir, point.scenario)))
  }
  return checkFaena(parsed.data, scenarios)
}
