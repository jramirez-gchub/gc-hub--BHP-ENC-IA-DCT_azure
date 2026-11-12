/** Entry point of the simulator process (development only). Builds the context and starts the modules. */
import { ConfigError, loadConfig } from './config.ts'
import { createLogger } from './runtime/context.ts'
import type { SimContext } from './runtime/context.ts'
import { CameraFeeds } from './runtime/feeds.ts'
import { Simulation } from './runtime/simulation.ts'
import { loadScenarioFile } from './scenario/load.ts'
import { startControlServer } from './control/server.ts'
import { createDetector } from './detector/index.ts'
import { EdgeSupervisor } from './edge/supervisor.ts'
import { FaultController } from './faults/controller.ts'
import { LinkFaults } from './faults/link.ts'
import { DeliveryTracker } from './faults/reconciliation.ts'
import { GUIONES_DIR, loadScripts, ScriptRunner } from './faults/scripts.ts'
import { createToxiproxyClient } from './faults/toxiproxy.ts'
import { listScenarios } from './control/scenarios.ts'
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
    const delivery = new DeliveryTracker()
    const supervisor = new EdgeSupervisor({ ctx, delivery, testIdentityDir: config.edge.testIdentityDir })
    ctx.delivery = delivery
    ctx.edge = supervisor
    // The tracker also sees findings while the edge is down: it is the record of what was generated.
    const offDelivery = ctx.findings?.onChange(finding => delivery.generated(finding.id))
    const offReset = simulation.onReset(() => delivery.startRun((ctx.findings?.list() ?? []).map(f => f.id)))
    supervisor.begin()
    closers.push(() => { offDelivery?.(); offReset() })
    closers.push(() => supervisor.close())
  }
  const faultLink = config.link == null ? undefined : new LinkFaults(createToxiproxyClient({ baseUrl: config.link.url, token: config.link.token }))
  const faults = new FaultController({
    now: () => Date.now(),
    simulation,
    feeds,
    log,
    ...(ctx.onvif === undefined ? {} : { onvif: ctx.onvif }),
    ...(ctx.edge === undefined ? {} : { edge: ctx.edge }),
    ...(faultLink === undefined ? {} : { link: faultLink }),
  })
  // A previous run killed with the link cut must not leave it cut.
  void faultLink?.resetAll().catch(() => log.warn('link reset at boot failed'))
  faults.startTimer()
  ctx.faults = faults
  ctx.scripts = new ScriptRunner({
    simulation,
    faults,
    scripts: () => loadScripts(GUIONES_DIR, faults, log),
    loadScenario: async id => (await listScenarios(log)).find(s => s.id === id),
    log,
  })
  closers.push(async () => {
    ctx.scripts?.dispose()
    faults.dispose()
    // Leave no fault behind: the link must not stay cut after the simulator stops.
    await faults.stopAll()
  })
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
