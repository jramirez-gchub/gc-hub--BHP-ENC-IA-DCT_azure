/**
 * Runtime of one operating point of the site (Fase 10): its own world (`Simulation`), camera feeds, detector, PPE
 * observer, director ("life"), edge (supervisor, agent, own certificate and own data folder), evidence on demand,
 * faults and guiones. It gives the edge its `PointServices`: live inventory, zone ids, versions and the desired
 * configuration applied to the world (`cfg/zones`) and to the detector (`cfg/rules`).
 * Data folder: `<dataDir>/points/<pointId>/` (ledger, evidence, edge outbox, uploads, config, audit).
 */
import { join } from 'node:path'
import type { Inventory, Observations, RulesConfig, ZonesConfig } from '@gchub/edge-contract'
import type { SimConfig } from '../config.ts'
import { createDetector } from '../detector/index.ts'
import type { Detector } from '../detector/index.ts'
import { Observer } from '../detector/observer.ts'
import { readStoredConfig } from '../edge/desired-config.ts'
import { EvidenceFetcher } from '../edge/evidence-fetch.ts'
import type { RenderEvidenceFn } from '../edge/evidence-fetch.ts'
import { EdgeSupervisor } from '../edge/supervisor.ts'
import type { SitePoint } from '../faena/load.ts'
import type { PointProfile } from '../faena/schema.ts'
import { FaultController } from '../faults/controller.ts'
import { DeliveryTracker } from '../faults/reconciliation.ts'
import { GUIONES_DIR, loadScripts, ScriptRunner } from '../faults/scripts.ts'
import { PointFaults } from '../faults/site-faults.ts'
import type { FindingRecipe } from '../history/types.ts'
import { withFields } from '../runtime/context.ts'
import type { Logger, PointServices, SimContext, SiteView } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import type { Scenario } from '../scenario/schema.ts'
import { CATALOG } from '../faults/catalog.ts'
import { listScenarios } from '../control/scenarios.ts'
import type { OnvifDevices } from '../onvif/devices.ts'
import { Director } from './director.ts'
import { cameraSignature, contractZones, liveInventory, observedZones, rulesFromConfig, worldCameras, zonesFromConfig } from './zones.ts'

export interface OperatingPointOptions {
  /** Configuration of the whole site. The point gets a copy with its own data folder and identity. */
  config: SimConfig
  point: SitePoint
  /** World of the point (the scenario of the manifest, or the `SIM_SCENARIO` override of this point). */
  scenario: Scenario
  log: Logger
  /** Recipes of the historical findings of this point. */
  recipes: ReadonlyMap<string, FindingRecipe>
  renderEvidence: RenderEvidenceFn
  /** Battery of the last telemetry of the seed, or `null`. */
  batteryStartPct: number | null
  /** Real time in epoch ms (director, inventory). */
  now: () => number
  site?: SiteView
}

/** Configuration of one point: own data folder and own edge identity (`<tlsDir>/<pointId>`). */
export function pointConfig(config: SimConfig, pointId: string): SimConfig {
  const edge = config.edge === undefined ? undefined : { ...config.edge, point: pointId, tlsDir: join(config.edge.tlsDir, pointId) }
  return { ...config, dataDir: join(config.dataDir, 'points', pointId), ...(edge === undefined ? {} : { edge }) }
}

export class OperatingPoint implements PointServices {
  readonly pointId: string
  readonly ctx: SimContext
  readonly simulation: Simulation
  readonly feeds: CameraFeeds
  readonly evidence: EvidenceFetcher
  readonly director: Director | null
  readonly #o: OperatingPointOptions
  readonly #listeners = new Set<() => void>()
  readonly #off: (() => void)[] = []
  #detector: Detector | null = null
  #observer: Observer | null = null
  #supervisor: EdgeSupervisor | null = null
  /** Versions of the release the edge runs (edge update), or `null`: those of the manifest. */
  #release: { software: string, model: string } | null = null
  #faults: FaultController | null = null
  #zones: ZonesConfig | null = null
  #rules: RulesConfig | null = null
  #zonesVersion: number
  #cameras = ''
  /** Observation periods that closed while the edge was down. */
  droppedObservations = 0

  constructor(options: OperatingPointOptions) {
    this.#o = options
    this.pointId = options.point.config.pointId
    this.#zonesVersion = options.point.config.zonesVersion
    const log = withFields(options.log, { point: this.pointId })
    const config = pointConfig(options.config, this.pointId)
    const onError = (error: unknown): void => {
      log.error('runtime error', { error: error instanceof Error ? error.message : String(error) })
    }
    this.simulation = new Simulation({ scenario: options.scenario, seed: config.seed, onError })
    this.feeds = new CameraFeeds(this.simulation, { width: config.width, height: config.height, onError })
    this.ctx = { config, simulation: this.simulation, feeds: this.feeds, log, point: this, ...(options.site === undefined ? {} : { site: options.site }) }
    this.evidence = new EvidenceFetcher({ recipes: options.recipes, render: options.renderEvidence, log })
    const profile = options.point.config.profile
    const director = profile === null
      ? null
      : new Director({
          pointId: this.pointId,
          profile,
          simulation: this.simulation,
          zones: () => contractZones(this.simulation.world),
          now: options.now,
          seed: config.seed,
          activity: config.site?.activity ?? 1,
          paused: () => this.ctx.scripts?.status().state === 'running',
          log,
        })
    this.director = director
    if (director !== null) this.ctx.director = director
    // A configuration stored by a previous run applies before the retained message arrives.
    const stored = readStoredConfig(join(config.dataDir, 'edge', 'config', 'zones.json'), this.pointId)
    if (stored.zones !== null && this.applyZones(stored.zones) !== null) log.warn('stored zones could not be applied')
    if (stored.rules !== null) this.#rules = stored.rules
    this.#cameras = cameraSignature(this.simulation.world)
    this.#off.push(this.simulation.onReset(world => {
      // A new run starts from the scenario: put the applied zones back.
      if (this.#zones !== null) {
        try {
          world.setZones(zonesFromConfig(this.#zones, world.zoneConfigs, worldCameras(world, this.simulation.scenario)))
        }
        catch {
          log.warn('applied zones do not fit the new scenario')
        }
      }
      this.#cameras = cameraSignature(world)
      this.#changed()
    }))
    this.#off.push(this.simulation.onTick(world => {
      if (world.tick % 15 !== 0) return
      const signature = cameraSignature(world)
      if (signature === this.#cameras) return
      this.#cameras = signature
      this.#changed()
    }))
  }

  get detector(): Detector | null { return this.#detector }
  get supervisor(): EdgeSupervisor | null { return this.#supervisor }
  get observer(): Observer | null { return this.#observer }
  get name(): string { return this.#o.point.config.name }

  /** Detector, ledger and evidence of live findings. */
  startDetector(): void {
    const detector = createDetector(this.ctx)
    this.#detector = detector
    this.ctx.findings = detector
    if (this.#rules !== null) detector.setRules(rulesFromConfig(this.#rules))
    this.evidence.attachFindings(detector)
  }

  attachOnvif(devices: OnvifDevices): void {
    this.ctx.onvif = devices
  }

  /** The edge of the point and its PPE observer. Needs `config.edge`. */
  startEdge(): void {
    const config = this.ctx.config
    const delivery = new DeliveryTracker()
    const supervisor = new EdgeSupervisor({
      ctx: this.ctx,
      delivery,
      testIdentityDir: config.edge?.testIdentityDir,
      deps: { evidence: this.evidence, ...(this.#o.batteryStartPct === null ? {} : { batteryStartPct: this.#o.batteryStartPct }) },
    })
    this.#supervisor = supervisor
    this.ctx.delivery = delivery
    this.ctx.edge = supervisor
    const offDelivery = this.ctx.findings?.onChange(finding => delivery.generated(finding.id))
    const offReset = this.simulation.onReset(() => delivery.startRun((this.ctx.findings?.list() ?? []).map(f => f.id)))
    this.#off.push(() => { offDelivery?.(); offReset() })
    supervisor.begin()
    this.#observer = new Observer({
      pointId: this.pointId,
      simulation: this.simulation,
      zones: () => observedZones(this.simulation.world),
      clock: () => supervisor.chaos.now(),
      periodSec: config.site?.observationPeriodSec,
      cameraDown: id => this.feeds.mode(id).kind === 'down' || this.#deviceDown(id),
      observing: () => supervisor.running,
      onPeriod: observations => this.#publishObservations(observations),
      frame: { width: config.width, height: config.height },
    })
  }

  #deviceDown(simCameraId: string): boolean {
    try {
      return this.ctx.onvif?.options(simCameraId).unreachable === true
    }
    catch {
      return true
    }
  }

  #publishObservations(observations: Observations): void {
    const agent = this.#supervisor?.agent ?? null
    if (agent === null) {
      this.droppedObservations++
      return
    }
    agent.publishObservations(observations)
  }

  /** Faults of the point, with the link faults of the site (`link`, shared). */
  startFaults(link: FaultController | null): void {
    const own = new FaultController({
      now: () => Date.now(),
      simulation: this.simulation,
      feeds: this.feeds,
      log: this.ctx.log,
      ...(this.ctx.onvif === undefined ? {} : { onvif: this.ctx.onvif }),
      ...(this.ctx.edge === undefined ? {} : { edge: this.ctx.edge }),
    }, CATALOG.filter(def => def.group !== 'link'))
    own.startTimer()
    this.#faults = own
    const faults = new PointFaults(own, link)
    this.ctx.faults = faults
    const pointId = this.pointId
    this.ctx.scripts = new ScriptRunner({
      simulation: this.simulation,
      faults,
      // Only the guiones of a scenario of this point: a guion never loads the world of another point.
      scripts: async () => {
        const own = new Set((await listScenarios(this.ctx.log)).filter(s => s.point === pointId).map(s => s.id))
        return (await loadScripts(GUIONES_DIR, faults, this.ctx.log)).filter(script => own.has(script.scenario))
      },
      loadScenario: async id => (await listScenarios(this.ctx.log)).find(s => s.id === id && s.point === pointId),
      log: this.ctx.log,
    })
  }

  /** Starts the world loop and the observer. */
  start(): void {
    this.#observer?.start()
    this.simulation.start()
  }

  async close(): Promise<void> {
    this.ctx.scripts?.dispose()
    this.#faults?.dispose()
    await this.ctx.faults?.stopAll().catch(() => undefined)
    this.#observer?.dispose()
    this.director?.dispose()
    for (const off of this.#off.splice(0)) off()
    await this.#supervisor?.close()
    this.simulation.pause()
    this.feeds.dispose()
    await this.#detector?.dispose()
  }

  // ------------------------------------------------------------------ PointServices

  inventory(): Inventory {
    return liveInventory(this.#o.point.config, this.simulation.scenario, this.simulation.world, {
      zonesVersion: this.#zonesVersion,
      versions: this.versions(),
      now: new Date(this.#o.now()),
    })
  }

  zoneContractId(simZoneId: string | null): string | null {
    if (simZoneId === null) return null
    return this.simulation.world.zoneConfigs.find(zone => zone.id === simZoneId)?.contractId ?? null
  }

  versions(): { software: string, model: string, rules: string } {
    const v = this.#o.point.config.versions
    const release = this.#release
    // A release installed by the edge update replaces the software and the model of the manifest.
    // A rules configuration of the cloud changes the rules the detector runs: the version says which one.
    return { software: release?.software ?? v.software, model: release?.model ?? v.model, rules: this.#rules === null ? v.rules : `${v.rules}+cfg.${this.#rules.version}`.slice(0, 40) }
  }

  setReleaseVersions(versions: { software: string, model: string } | null): void {
    this.#release = versions === null ? null : { ...versions }
  }

  applyZones(config: ZonesConfig): string | null {
    const world = this.simulation.world
    try {
      world.setZones(zonesFromConfig(config, world.zoneConfigs, worldCameras(world, this.simulation.scenario)))
    }
    catch {
      return 'zones do not fit the world'
    }
    this.#zones = config
    this.#zonesVersion = config.version
    this.ctx.log.info('zones applied', { version: config.version, zones: config.zones.length })
    this.#changed()
    return null
  }

  applyRules(config: RulesConfig): string | null {
    this.#rules = config
    this.#detector?.setRules(rulesFromConfig(config))
    this.ctx.log.info('rules applied', { version: config.version, rules: config.rules.length })
    this.#changed()
    return null
  }

  appliedVersions(): { zones: number, rules: number } {
    return { zones: this.#zonesVersion, rules: this.#rules?.version ?? 0 }
  }

  profile(): PointProfile | null {
    return this.#o.point.config.profile
  }

  onInventoryChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      }
      catch (error) {
        this.ctx.log.error('inventory listener failed', { error: error instanceof Error ? error.message : 'unknown' })
      }
    }
  }
}
