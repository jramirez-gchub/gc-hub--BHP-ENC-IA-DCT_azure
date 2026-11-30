/**
 * Entry point of the simulator process (development only). Composes the simulated site (Fase 10): the 10 points of
 * `faena/faena.json` (each operating point with its own world and edge, each point that is not activated with a light
 * edge), the one-month seed written before the edges connect, and the services shared by every point (raw video,
 * ONVIF devices, link faults, control API and console).
 */
import { join } from 'node:path'
import { ConfigError, loadConfig } from './config.ts'
import { startControlServer } from './control/server.ts'
import { EvidenceNotFoundError } from './edge/evidence-fetch.ts'
import { prepareReleaseCatalog } from './edge/release-catalog.ts'
import type { RenderEvidenceFn } from './edge/evidence-fetch.ts'
import { EpisodeError, episodeTruth, renderEvidence } from './episodes/index.ts'
import { loadFaena } from './faena/index.ts'
import { CATALOG } from './faults/catalog.ts'
import { FaultController } from './faults/controller.ts'
import { LinkFaults } from './faults/link.ts'
import { createToxiproxyClient } from './faults/toxiproxy.ts'
import { startOnvifServer } from './onvif/index.ts'
import { createLogger } from './runtime/context.ts'
import { loadScenarioFile } from './scenario/load.ts'
import { prepareSeed } from './site/seed.ts'
import { Site } from './site/site.ts'
import { startRawServer } from './video/raw-server.ts'

const log = createLogger()

async function main(): Promise<void> {
  const startedAt = performance.now()
  const config = loadConfig()
  const site = config.site
  if (site === undefined) throw new ConfigError('site configuration is missing')
  const faena = await loadFaena(site.faenaPath)
  const scenarioOverride = config.scenarioPath === '' ? null : await loadScenarioFile(config.scenarioPath)

  // The seed is ready before any edge connects: the app loads it, then the live messages add to it.
  const seed = await prepareSeed({ faena, dir: site.seedDir, maxAgeMin: site.seedMaxAgeMin, seed: config.seed, now: new Date(), log })
  // The release catalog too (edge update, ADR 0028): the app offers its versions and serves its artifacts.
  if (site.releaseDir !== null) prepareReleaseCatalog({ dir: site.releaseDir, now: new Date(), log })
  const episodeDeps = { faena, cacheDir: join(config.dataDir, 'episodes'), ffmpegPath: config.ffmpegPath, log, width: config.width, height: config.height }
  const render: RenderEvidenceFn = async (recipe, kind) => {
    try {
      return await renderEvidence(recipe, kind, episodeDeps)
    }
    catch (error) {
      if (error instanceof EpisodeError) throw new EvidenceNotFoundError(error.message)
      throw error
    }
  }

  const world = new Site({
    config,
    faena,
    log,
    seed,
    renderEvidence: render,
    episodeTruth: recipe => episodeTruth(recipe, { faena, width: config.width, height: config.height }),
    now: () => Date.now(),
    scenarioOverride,
  })
  const points = world.operating
  const closers: (() => Promise<void> | void)[] = []
  if (config.video && points.length > 0) {
    const first = points[0]
    if (first !== undefined) {
      // Site configuration and log: the raw server serves the cameras of every point.
      const raw = await startRawServer({ ...first.ctx, config, log }, { feedsFor: id => world.feedsFor(id), allFeeds: () => points.map(p => p.feeds) })
      closers.push(() => raw.close())
      log.info('raw video server listening', { host: config.raw.host, port: raw.port })
    }
  }
  if (config.detector) for (const point of points) point.startDetector()
  const onvif = config.onvif
  if (onvif?.enabled === true && onvif.username !== null && onvif.password !== null && points.length > 0) {
    // Before the edges: each edge is the only ONVIF client of the devices of its point.
    const server = await startOnvifServer(points.map(p => p.simulation), {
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
    points.forEach((point, index) => {
      const devices = server.deviceSets[index]
      if (devices !== undefined) point.attachOnvif(devices)
    })
    closers.push(() => server.close())
  }
  if (config.edge?.enabled === true) {
    // The edges read the findings stores, so they start after the detectors.
    for (const point of points) point.startEdge()
    world.startLightEdges()
    closers.push(() => world.closeLightEdges())
  }
  // One link for the whole site: its faults belong to one controller that every point shows.
  const linkClient = config.link == null ? undefined : new LinkFaults(createToxiproxyClient({ baseUrl: config.link.url, token: config.link.token }))
  const firstPoint = points[0]
  const linkFaults = linkClient === undefined || firstPoint === undefined
    ? null
    : new FaultController({ now: () => Date.now(), simulation: firstPoint.simulation, feeds: firstPoint.feeds, link: linkClient, log }, CATALOG.filter(def => def.group === 'link'))
  // A previous run killed with the link cut must not leave it cut.
  void linkClient?.resetAll().catch(() => log.warn('link reset at boot failed'))
  linkFaults?.startTimer()
  for (const point of points) point.startFaults(linkFaults)
  closers.push(async () => {
    linkFaults?.dispose()
    await linkFaults?.stopAll()
  })
  const control = await startControlServer(world, { config, log })
  closers.push(() => control.close())
  for (const point of points) {
    point.start()
    closers.push(() => point.close())
  }
  log.info('simulator started', {
    points: world.points().length,
    operating: points.length,
    notActivated: world.dormantCount,
    activity: site.activity,
    seed: config.seed,
    width: config.width,
    height: config.height,
    startupMs: Math.round(performance.now() - startedAt),
  })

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
