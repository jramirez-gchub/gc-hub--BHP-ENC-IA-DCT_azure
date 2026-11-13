/** Scenario files of `apps/simulator/scenarios/`. The client sends a scenario id, never a path. */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadScenarioFile } from '../scenario/load.ts'
import type { Scenario } from '../scenario/schema.ts'
import type { Logger } from '../runtime/context.ts'

export const SCENARIOS_DIR = fileURLToPath(new URL('../../scenarios/', import.meta.url))

export interface ScenarioInfo { id: string, title: string, point: string }

/** Loads every valid scenario file. An invalid file is skipped and logged. */
export async function listScenarios(log: Logger, dir: string = SCENARIOS_DIR): Promise<Scenario[]> {
  const names = (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
  const out: Scenario[] = []
  for (const name of names) {
    try {
      out.push(await loadScenarioFile(join(dir, name)))
    }
    catch {
      log.warn('scenario file skipped', { file: name })
    }
  }
  return out
}

export function describeScenario(s: Scenario): ScenarioInfo {
  return { id: s.id, title: s.title, point: s.point }
}
