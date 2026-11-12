/** Entry point of the simulator process (development only). Builds the context and starts the modules. */
import { ConfigError, loadConfig } from './config.ts'
import { createLogger } from './runtime/context.ts'
import type { SimContext } from './runtime/context.ts'
import { CameraFeeds } from './runtime/feeds.ts'
import { Simulation } from './runtime/simulation.ts'
import { loadScenarioFile } from './scenario/load.ts'
import { startControlServer } from './control/server.ts'
import { createDetector } from './detector/index.ts'
import { startEdge } from './edge/index.ts'
import { startOnvifServer } from './onvif/index.ts'
import { startRawServer } from './video/raw-server.ts'

const log = createLogger()

async function main(): Promise<void> {
  const config = loadConfig()
  const scenario = await loadScenarioFile(config.scenarioPath)
  const onError = (error: unknown): void => {
    log.error('runtime error', { error: error instanceof Error ? error.message : String(error) })
  }
  const simulation = new Simulation({ scenario, seed: config.seed, onError })
  const feeds = new CameraFeeds(simulation, { width: config.width, height: config.height, onError })
  const ctx: SimContext = { config, simulation, feeds, log }

  const closers: (() => Promise<void> | void)[] = []
  if (config.video) {
    const raw = await startRawServer(ctx)
    closers.push(() => raw.close())
    log.info('raw video server listening', { host: config.raw.host, port: raw.port })
  }
  if (config.detector) {
    const detector = createDetector(ctx)
    ctx.findings = detector
    closers.push(() => detector.dispose())
  }
  const onvif = config.onvif
  if (onvif?.enabled === true && onvif.username !== null && onvif.password !== null) {
    // Before the edge: the edge is the only ONVIF client of these devices.
    const devices = await startOnvifServer(simulation, {
      host: onvif.host,
      port: onvif.port,
      username: onvif.username,
      password: onvif.password,
      allowWsse: onvif.allowWsse,
      digestAlgorithms: onvif.digestAlgorithms,
      rtspBase: onvif.rtspBase,
      width: config.width,
      height: config.height,
      log,
    })
    ctx.onvif = devices.devices
    closers.push(() => devices.close())
  }
  if (config.edge?.enabled === true) {
    // The edge reads the findings store, so it starts after the detector.
    const edge = startEdge(ctx)
    closers.push(() => edge.close())
  }
  const control = await startControlServer(ctx)
  closers.push(() => control.close())
  simulation.start()
  closers.push(() => { simulation.pause(); feeds.dispose() })
  log.info('simulator started', { scenario: scenario.id, seed: config.seed, width: config.width, height: config.height })

  let stopping = false
  const shutdown = (signal: string): void => {
    if (stopping) return
    stopping = true
    log.info('shutting down', { signal })
    void Promise.all(closers.reverse().map(close => close())).then(() => process.exit(0), () => process.exit(1))
    setTimeout(() => process.exit(1), 5000).unref()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

main().catch((error: unknown) => {
  // Config and scenario messages name variables, never values.
  const message = error instanceof Error ? error.message : 'unknown error'
  log.error('simulator failed to start', { kind: error instanceof ConfigError ? 'config' : 'startup', message })
  process.exit(1)
})
