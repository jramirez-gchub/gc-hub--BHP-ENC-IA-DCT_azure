import { readFileSync } from 'node:fs'
import { request, type APIRequestContext } from '@playwright/test'

/** Control console of the simulator (127.0.0.1 only). */
export const SIM_URL = process.env.SIM_URL ?? 'http://127.0.0.1:8700'
const ENV_FILE = new URL('../../.env', import.meta.url)

/**
 * Token of the simulator console, read from the repository .env like scripts/sim-e2e.sh. It never goes to the output
 * or to a process argument. Empty when the console runs without a token (SIM_CONTROL_AUTH=off).
 */
function controlToken(): string {
  if (process.env.SIM_CONTROL_TOKEN) return process.env.SIM_CONTROL_TOKEN
  try {
    const line = readFileSync(ENV_FILE, 'utf8').split('\n').find(l => l.startsWith('SIM_CONTROL_TOKEN='))
    return line ? line.slice('SIM_CONTROL_TOKEN='.length).trim() : ''
  }
  catch {
    return ''
  }
}

export async function simApi(): Promise<APIRequestContext> {
  const token = controlToken()
  return request.newContext({ baseURL: SIM_URL, extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {} })
}

/** Loads a scenario on P-01 and starts it, like `begin_run` in scripts/sim-e2e.sh. */
export async function runScenario(id: string): Promise<void> {
  const sim = await simApi()
  try {
    for (const [path, data] of [['/api/faults/stop-all', {}], ['/api/scenario', { id }], ['/api/sim/start', {}]] as const) {
      const res = await sim.post(path, { data })
      if (!res.ok()) throw new Error(`simulator ${path}: ${res.status()}`)
    }
  }
  finally {
    await sim.dispose()
  }
}
