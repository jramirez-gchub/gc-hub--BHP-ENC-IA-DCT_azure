/**
 * Development entry point of the console: Simulation + CameraFeeds + control server. No video, no detector.
 * Run: `node src/control/dev.ts`. Without SIM_CONTROL_TOKEN it creates a throwaway token and writes it to a
 * 0600 file in a private (0700) directory made with `mkdtemp`
 * (the path is printed, the token is not).
 */
import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SCENARIO, loadConfig } from '../config.ts'
import { createLogger } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import { loadScenarioFile } from '../scenario/load.ts'
import { startControlServer } from './server.ts'

const env: Record<string, string | undefined> = { ...process.env }
const log = createLogger()

if (!env.SIM_CONTROL_TOKEN) {
  env.SIM_CONTROL_TOKEN = randomBytes(24).toString('hex')
  // Unpredictable directory (mode 0700) and exclusive create: no other user can pre-create or read the file.
  const file = join(mkdtempSync(join(tmpdir(), 'gchub-sim-')), 'dev-token')
  writeFileSync(file, env.SIM_CONTROL_TOKEN, { mode: 0o600, flag: 'wx' })
  log.info('throwaway console token written', { file })
}
env.SIM_RAW_TOKEN ??= randomBytes(24).toString('hex')

const config = loadConfig(env)
const simulation = new Simulation({ scenario: await loadScenarioFile(config.scenarioPath === '' ? DEFAULT_SCENARIO : config.scenarioPath), seed: config.seed })
const feeds = new CameraFeeds(simulation, { width: config.width, height: config.height })
const server = await startControlServer({ config, simulation, feeds, log })
simulation.start()
log.info('console ready', { url: `http://127.0.0.1:${server.port}/` })

const shutdown = (): void => {
  simulation.dispose()
  feeds.dispose()
  void server.close().then(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
