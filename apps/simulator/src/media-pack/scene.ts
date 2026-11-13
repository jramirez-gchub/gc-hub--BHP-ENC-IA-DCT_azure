/** Scene file of the example media pack: one scenario, the camera to render and the length of the clip. */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { parseScenario } from '../scenario/load.ts'
import { cameraIdSchema, scenarioSchema } from '../scenario/schema.ts'
import type { Scenario } from '../scenario/schema.ts'

/** Base name of the files. The web app reads the same names from its fixtures (`V01_...` to `V10_...`). */
const BASE_NAME = /^V\d{2}_[a-z0-9_]{1,80}$/

export const MAX_SCENE_BYTES = 1024 * 1024

export const sceneSchema = z.strictObject({
  base: z.string().regex(BASE_NAME),
  /** What the scene shows, for the people who edit the file. Never used by the code. */
  description: z.string().min(1).max(300),
  camera: cameraIdSchema,
  /** World time at the first frame of the clip. The world runs from 0, so the actors are in place. */
  startSec: z.number().min(0).max(600).default(0),
  seconds: z.number().min(1).max(60),
  seed: z.number().int().min(0).max(2 ** 31).default(1),
  scenario: scenarioSchema,
}).refine(scene => scene.scenario.cameras.some(c => c.id === scene.camera), { message: 'camera is not in the scenario', path: ['camera'] })

export interface Scene {
  base: string
  description: string
  camera: string
  startSec: number
  seconds: number
  seed: number
  scenario: Scenario
}

export class SceneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SceneError'
  }
}

export function parseScene(input: unknown): Scene {
  // The scenario gets its own readable error list.
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  const scenario = parseScenario(raw.scenario)
  const result = sceneSchema.safeParse({ ...raw, scenario })
  if (!result.success) throw new SceneError(`invalid scene: ${result.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`)
  return result.data
}

/** Reads every `*.json` file of a folder, sorted by file name. A base name must match its file name. */
export async function loadScenes(dir: string): Promise<Scene[]> {
  const names = (await readdir(dir)).filter(n => n.endsWith('.json')).sort()
  const scenes: Scene[] = []
  for (const name of names) {
    const path = join(dir, name)
    if ((await stat(path)).size > MAX_SCENE_BYTES) throw new SceneError(`${name} is larger than ${MAX_SCENE_BYTES} bytes`)
    let json: unknown
    try {
      json = JSON.parse(await readFile(path, 'utf8'))
    } catch {
      throw new SceneError(`${name} is not valid JSON`)
    }
    const scene = parseScene(json)
    if (`${scene.base}.json` !== name) throw new SceneError(`${name}: the base name must match the file name`)
    scenes.push(scene)
  }
  return scenes
}
