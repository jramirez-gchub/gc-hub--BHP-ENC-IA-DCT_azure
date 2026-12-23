/**
 * The simulated edge device of one monitoring point. It sits between the simulator (world, detector) and
 * the cloud and talks to the cloud only through the contract `@gchub/edge-contract`:
 * MQTT events (outbox, QoS 1), commands with a signed JWS, evidence files over HTTPS, releases with a signed JWS
 * (edge update, `updater.ts`).
 *
 * Time: `clock` is the edge wall clock. `capturedAt` of a finding is `clock()` at the moment it opens,
 * never the fictional time of the scenario. A later phase injects a skewed clock here.
 * Privacy: no message carries an actor id. The finding store gives none.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildTopic,
  edgeSource,
  edgeSubscriptionFilters,
  eventSchemaForTopic,
  makeEvent,
  MESSAGE_TYPES,
  parseTopic,
  pointIdOfZone,
  TOPIC_SPECS,
} from '@gchub/edge-contract'
import type { AnyCommandName, EdgeState, EvidenceDescriptor, EvidenceFetchRequest, Finding as ContractFinding, Health, Observations, PtzRequest, ReplayGuard, SnapshotRequest, Telemetry, TopicKind, UpdateStatus } from '@gchub/edge-contract'
import type { KeyObject } from 'node:crypto'
import { CLIP_SECONDS } from '../evidence/recorder.ts'
import type { DeliveryTracker } from '../faults/reconciliation.ts'
import { localHour } from '../faena/time.ts'
import { TELEMETRY } from '../history/model.ts'
import { solarPowerW } from '../history/rates.ts'
import type { Finding, FindingsStore, Logger, PointServices } from '../runtime/context.ts'
import type { Simulation } from '../runtime/simulation.ts'
import { createFileAuditLog } from './audit.ts'
import type { AuditLog } from './audit.ts'
import { CHAOS_CLASSES } from './chaos.ts'
import type { EdgeChaos } from './chaos.ts'
import { CommandHandler, RESPONSE_TYPES } from './commands.ts'
import type { CommandOutcome, CommandResponseData } from './commands.ts'
import { DesiredConfig } from './desired-config.ts'
import type { IncomingMessage, MqttLink } from './link.ts'
import type { LiveSessions } from './live.ts'
import type { CameraChange, CameraGateway } from './onvif/gateway.ts'
import { CONDITION_MAP, confidenceFor, EVENT_TYPE_MAP, SEVERITY_MAP, toContractCameraId } from './mapping.ts'
import { Outbox } from './outbox.ts'
import type { OutboxClass, OutboxItem } from './outbox.ts'
import type { Snapshots } from './snapshots.ts'
import { Updater } from './updater.ts'
import type { ReleaseView, UpdaterDeps, Versions } from './updater.ts'
import type { EvidenceFileKind, EvidenceUploader } from './uploader.ts'

export const SOFTWARE_VERSION = 'sim-edge/0.1.0'
export const MODEL_VERSION = 'sim-ground-truth-1'
export const RULES_VERSION = 'builtin-1'
export const TELEMETRY_PERIOD_MS = 10_000
/** Bound of `clockOffsetMs` in the telemetry schema of the contract. */
const MAX_CLOCK_OFFSET_MS = 86_400_000
export const CAMERA_POLL_MS = 1000
export const STATE_HEARTBEAT_MS = 60_000
const FLUSH_DEADLINE_MS = 3000
/**
 * Longest wait for the broker to confirm a command response before the follow-up work of the command
 * (`afterResponse`, e.g. the evidence upload) starts anyway. A link that is down must not block that work.
 */
export const RESPONSE_PUBLISH_WAIT_MS = 2000
const MAX_TRACKED_FINDINGS = 2000
/** Seconds of battery capacity model: 1200 Wh. */
const BATTERY_WH = 1200
/** Solar panel output by ambient look, in W. */
const SOLAR_W = { day: 320, dusk: 80, dust: 220, night: 0 } as const
/** Health of the energy, link and edge components (Fase 10). Thresholds with a hysteresis band. */
export const HEALTH_LIMITS = {
  batteryLowPct: 25,
  batteryOkPct: 30,
  linkDegradedMs: 1500,
  linkOkMs: 800,
  clockSkewMs: 30_000,
  restartWindowMs: 60_000,
  overheatC: 75,
} as const
/** Dust on the panels of the look `dust` cuts the solar power to this share. */
const DUST_HAZE = 0.7

export interface EdgeAgentDeps {
  pointId: string
  link: MqttLink
  simulation: Simulation
  /** Absent when the detector is off: the agent then reports no findings. */
  findings: FindingsStore | undefined
  dataDir: string
  publicKey: KeyObject
  replayGuard: ReplayGuard
  /** Edge wall clock. */
  clock: () => Date
  /** True time in ms, without the skew of `clock`. Only for the clock offset of the telemetry. Default: `Date.now`. */
  referenceNow?: () => number
  uploader: EvidenceUploader | null
  log: Logger
  outboxMax?: number
  /**
   * The cameras over ONVIF (`SIM_EDGE_CAMERA_MODE=onvif`): PTZ commands, reachability and image health.
   * Without it the agent reads the world directly (`world` mode, unit tests).
   */
  cameras?: CameraGateway
  /** Live video publishers (`live.start`, `live.stop`). Without it, these commands answer `unsupported`. */
  live?: LiveSessions
  /** Snapshot capture and upload (`snapshot`). Without it, the command answers `unsupported`. */
  snapshots?: Snapshots
  /** Fault switches (delay, reorder, duplicates, tamper, telemetry overrides). Without it nothing is altered. */
  chaos?: EdgeChaos
  /** Records generation, sending and acknowledgement of each finding (reconciliation). */
  delivery?: DeliveryTracker
  /** After a restart: send again the findings the cloud has not acknowledged. */
  resume?: boolean
  /**
   * Services of the live point (Fase 10): inventory, zone ids, versions, desired configuration applied to the world
   * and to the detector, statistical profile. Without it the agent works as in Fase 6 (fixed versions, zones stored only).
   */
  point?: PointServices
  /** `evidence.fetch` (contract v0.2). Without it, the command answers `unsupported`. */
  evidenceFetch?: (request: EvidenceFetchRequest) => CommandOutcome | Promise<CommandOutcome>
  /** Battery charge at the start, in percent (the last telemetry of the seed). Default 85. */
  batteryStartPct?: number
  /**
   * Edge update (ADR 0028): release public key, artifact downloader and the restart of the supervisor.
   * Without it, or with a `null` key or downloader, every `cfg/release` is ignored with one warning.
   */
  release?: Pick<UpdaterDeps, 'publicKey' | 'downloader' | 'restart' | 'timing'>
}

interface FindingTrack {
  cameraId: string
  zoneId: string | null
  modelVersion: string
  rulesVersion: string
  condition: ContractFinding['condition']
  capturedAt: string
  closedAt: string | null
  openSent: boolean
  closeSent: boolean
  started: Set<EvidenceFileKind>
  files: { thumbnail?: { sha256: string, bytes: number }, clip?: { sha256: string, bytes: number } }
}

export class EdgeAgent {
  readonly #d: EdgeAgentDeps
  readonly outbox: Outbox
  readonly #source: string
  readonly #bootId = randomUUID()
  readonly #bootAt: Date
  readonly #bootMonotonic = performance.now()
  readonly #tracks = new Map<string, FindingTrack>()
  readonly #cameras = new Map<string, boolean>()
  readonly #skippedCameras = new Set<string>()
  readonly #timers: ReturnType<typeof setInterval>[] = []
  readonly #commands: CommandHandler
  readonly #audit: AuditLog
  readonly #config: DesiredConfig
  /** Wall-clock ms at which each pending outbox item was queued. Items read from disk have none. */
  readonly #queuedAt = new Map<number, number>()
  /** Waiters of the command responses not yet confirmed by the broker, by outbox `seq`. */
  readonly #responseWaiters = new Map<number, { resolve: () => void, timer: ReturnType<typeof setTimeout> }>()
  readonly #streamHealth = new Map<string, string>()
  #release: ReturnType<typeof setTimeout> | null = null
  #unsubscribe: (() => void) | null = null
  #offCameras: (() => void) | null = null
  #retry: ReturnType<typeof setTimeout> | null = null
  #draining = false
  #stopping = false
  #battery = 85
  #lastTelemetry = performance.now()
  /** Bytes published since the last telemetry sample. */
  #txBytes = 0
  /** Last status sent per component (`energy`, `link`, `edge`). */
  readonly #componentHealth = new Map<string, string>()
  #offInventory: (() => void) | null = null
  readonly #updater: Updater
  /** Versions of the active release, or `null`: those of the point (manifest) or the fixed ones. */
  #releaseVersions: Versions | null = null

  constructor(deps: EdgeAgentDeps) {
    this.#d = deps
    this.#source = edgeSource(deps.pointId)
    this.#bootAt = deps.clock()
    this.#battery = deps.batteryStartPct ?? 85
    this.outbox = new Outbox({ dir: join(deps.dataDir, 'edge', 'outbox'), maxItems: deps.outboxMax, log: deps.log })
    this.#audit = createFileAuditLog(join(deps.dataDir, 'edge', 'audit', 'commands.jsonl'))
    this.#config = new DesiredConfig({ file: join(deps.dataDir, 'edge', 'config', 'zones.json'), pointId: deps.pointId })
    this.#commands = new CommandHandler({
      pointId: deps.pointId,
      publicKey: deps.publicKey,
      replayGuard: deps.replayGuard,
      clock: deps.clock,
      simulation: deps.simulation,
      audit: this.#audit,
      respond: (name, data, correlation) => this.#respond(name, data, correlation),
      log: deps.log,
      bootAt: this.#bootAt,
      ...(deps.cameras === undefined ? {} : { ptz: (request: PtzRequest) => (deps.cameras as CameraGateway).ptz(request) }),
      ...(deps.live === undefined ? {} : { live: deps.live }),
      ...(deps.snapshots === undefined ? {} : { snapshot: (request: SnapshotRequest, requestId: string) => (deps.snapshots as Snapshots).take(request, requestId) }),
      ...(deps.evidenceFetch === undefined ? {} : { evidenceFetch: deps.evidenceFetch }),
    })
    this.#updater = new Updater({
      pointId: deps.pointId,
      dataDir: deps.dataDir,
      publicKey: deps.release?.publicKey ?? null,
      downloader: deps.release?.downloader ?? null,
      restart: deps.release?.restart ?? null,
      ...(deps.release?.timing === undefined ? {} : { timing: deps.release.timing }),
      clock: deps.clock,
      emit: status => this.#emitUpdate(status),
      audit: this.#audit,
      log: deps.log,
      baseVersions: () => this.#baseVersions(),
      battery: () => deps.chaos?.batteryPct ?? this.#battery,
      health: () => ({ linkConnected: deps.link.connected, camerasOnline: [...this.#cameras.values()].filter(Boolean).length }),
      healthFails: () => deps.chaos?.updateHealthFails === true,
      setActiveVersions: (versions) => {
        this.#releaseVersions = versions
        deps.point?.setReleaseVersions?.(versions)
      },
      republish: () => {
        if (this.#stopping) return
        this.publishInventory()
        this.publishState(true)
      },
    })
  }

  /** Versions the edge reports: those of the active release, else those of the point, else the fixed ones of the simulator. */
  #versions(): { software: string, model: string, rules: string } {
    const base = this.#d.point?.versions() ?? { software: SOFTWARE_VERSION, model: MODEL_VERSION, rules: RULES_VERSION }
    const release = this.#releaseVersions
    return release === null ? base : { ...base, software: release.software, model: release.model }
  }

  /** Software and model versions when no release is active. */
  #baseVersions(): Versions {
    const v = this.#d.point?.versions() ?? { software: SOFTWARE_VERSION, model: MODEL_VERSION }
    return { software: v.software, model: v.model }
  }

  /** State of the edge update for the console. */
  releaseView(): ReleaseView {
    return this.#updater.view()
  }

  #zonesVersion(): number {
    return this.#d.point?.appliedVersions().zones ?? this.#config.zonesVersion
  }

  /** Random id of this process run. It changes at every start. */
  get bootId(): string { return this.#bootId }

  get connected(): boolean { return this.#d.link.connected }

  /** Round trip of the MQTT link in ms, or `null` when it is older than 60 s. */
  linkLatencyMs(): number | null { return this.#d.link.latencyMs() }

  /**
   * Publishes a raw payload on a contract topic of this point, with no envelope and no outbox. Fault injection only
   * (`malformed_message`). Resolves `sent` when the broker acknowledged it, `refused` when it did not.
   */
  async publishRaw(kind: TopicKind, payload: string): Promise<'sent' | 'refused'> {
    if (!this.#d.link.connected) return 'refused'
    try {
      await this.#d.link.publish(buildTopic(this.#d.pointId, kind), payload, { qos: 1, retain: false })
      return 'sent'
    }
    catch {
      return 'refused'
    }
  }

  /**
   * Stream monitor of the simulated edge: reports a camera whose video is frozen or slow. `null` clears it.
   * ONVIF events cover the other image problems.
   */
  reportStreamHealth(cameraId: string, reason: 'low_fps' | null): void {
    const key = reason ?? 'ok'
    if ((this.#streamHealth.get(cameraId) ?? 'ok') === key) return
    this.#streamHealth.set(cameraId, key)
    this.#health(cameraId, reason === null ? 'ok' : 'degraded', reason)
  }

  /** Hooks the link and the sources. `intervals: false` leaves the timers to the caller (tests). */
  start(options: { intervals?: boolean } = {}): void {
    const { link, findings, cameras } = this.#d
    if (cameras !== undefined) {
      for (const camera of cameras.list()) this.#cameras.set(camera.cameraId, camera.online)
      this.#offCameras = cameras.onChange(change => this.#onCameraChange(change))
      cameras.start()
    }
    this.pollCameras(false)
    link.onConnect(() => this.#onConnect())
    link.onMessage(message => {
      const topic = parseTopic(message.topic)
      if (topic?.kind === 'cmd_req') this.#commands.handle(message)
      else if (topic?.kind === 'cfg_zones' && topic.pointId === this.#d.pointId) this.#onConfig('zones', message)
      else if (topic?.kind === 'cfg_rules' && topic.pointId === this.#d.pointId) this.#onConfig('rules', message)
      else if (topic?.kind === 'cfg_release' && topic.pointId === this.#d.pointId) this.#updater.handle(message)
    })
    if (this.#d.point !== undefined) {
      this.#offInventory = this.#d.point.onInventoryChange(() => {
        if (this.#stopping) return
        this.publishInventory()
        this.publishState(true)
      })
    }
    // After a restart the edge reports it once, then `ok` when the window is over (telemetry checks it).
    if (this.#d.resume === true) this.#componentHealthChange('edge', 'degraded', 'edge_restart')
    if (findings !== undefined) {
      this.#unsubscribe = findings.onChange(finding => this.onFinding(finding))
      if (this.#d.resume === true && this.#d.delivery !== undefined) {
        // After a restart: the detector kept running. Send what the cloud has not seen.
        for (const finding of this.#d.delivery.unacknowledged(findings).reverse()) this.onFinding(finding)
      }
    }
    if (options.intervals !== false) {
      const every = (fn: () => void, ms: number): void => {
        const timer = setInterval(fn, ms)
        timer.unref()
        this.#timers.push(timer)
      }
      every(() => this.pollCameras(true), CAMERA_POLL_MS)
      every(() => this.sendTelemetry(), TELEMETRY_PERIOD_MS)
      every(() => { if (this.#d.link.connected) this.publishState(true) }, STATE_HEARTBEAT_MS)
      this.#d.uploader?.start()
    }
    // After a restart: a release in progress goes on (download resume, health check of a new version).
    this.#updater.start()
  }

  /** Clean shutdown: offline state, flush the outbox (bounded wait), close the link. */
  async stop(options: { crash?: boolean } = {}): Promise<void> {
    if (this.#stopping) return
    this.#stopping = true
    if (this.#release !== null) clearTimeout(this.#release)
    this.#unsubscribe?.()
    this.#offCameras?.()
    this.#offInventory?.()
    await this.#updater.stop()
    await this.#d.cameras?.stop()
    for (const timer of this.#timers) clearInterval(timer)
    if (this.#retry !== null) clearTimeout(this.#retry)
    this.#d.uploader?.stop()
    await this.#d.live?.stopAll()
    if (options.crash === true) {
      // No offline state and no flush: the broker publishes the Will.
      this.#settleAllResponses()
      await this.#d.link.end(true)
      return
    }
    this.publishState(false)
    const deadline = performance.now() + FLUSH_DEADLINE_MS
    while (this.#d.link.connected && this.outbox.length > 0 && performance.now() < deadline) {
      await this.drain()
      if (this.outbox.length > 0) await new Promise(resolve => setTimeout(resolve, 50))
    }
    this.#settleAllResponses()
    await this.#d.link.end()
  }

  // ------------------------------------------------------------------ sending

  /**
   * Sends pending events in `seq` order and removes each one after the broker confirmed it. Fault switches
   * (`chaos`) may hold events, send them newest first, or send them twice.
   */
  async drain(): Promise<void> {
    if (this.#draining) return
    this.#draining = true
    try {
      while (this.#d.link.connected) {
        const item = this.#nextItem()
        if (item === undefined) {
          this.#scheduleRelease()
          return
        }
        const sentAt = this.#d.clock().toISOString()
        const event = makeEvent({
          type: item.type,
          source: this.#source,
          data: item.data,
          seq: item.seq,
          id: item.id,
          time: item.time,
          // The send time changes at every attempt. `time` and `capturedAt` never change.
          sentAt,
        })
        const message = JSON.stringify(event)
        const options = {
          qos: item.qos,
          retain: item.retain,
          ...(item.correlation === null ? {} : { correlationData: Buffer.from(item.correlation, 'base64') }),
        }
        const finding = item.class === 'finding' ? findingRef(item.data) : null
        if (finding !== null) this.#d.delivery?.sent(finding.findingId, finding.status)
        try {
          await this.#d.link.publish(item.topic, message, options)
        }
        catch {
          this.#scheduleRetry()
          return
        }
        this.#txBytes += Buffer.byteLength(message, 'utf8')
        this.outbox.ack(item.seq)
        this.#queuedAt.delete(item.seq)
        this.#settleResponse(item.seq)
        if (finding !== null) this.#d.delivery?.acked(finding.findingId, finding.status)
        const chaos = this.#d.chaos
        if (chaos !== undefined && chaos.duplicate && CHAOS_CLASSES.has(item.class)) {
          // Same id and seq: the cloud must drop it.
          await this.#d.link.publish(item.topic, message, options).then(() => {
            chaos.duplicatesSent++
            this.#d.delivery?.duplicateSent()
          }, () => undefined)
        }
      }
    }
    finally {
      this.#draining = false
    }
  }

  /** The item to send now, or `undefined` when nothing is pending or everything is held. */
  #nextItem(): OutboxItem | undefined {
    const chaos = this.#d.chaos
    const hold = chaos?.holdFor() ?? 0
    if (hold <= 0) return this.outbox.peek()
    const now = Date.now()
    const pending = this.outbox.list()
    const held = pending.filter(item => CHAOS_CLASSES.has(item.class))
    const free = pending.filter(item => !CHAOS_CLASSES.has(item.class))
    const expired = (item: OutboxItem): boolean => now >= (this.#queuedAt.get(item.seq) ?? 0) + hold
    const reorder = (chaos?.reorderWindowMs ?? 0) > 0
    // A window opens when its oldest event is due. Then everything of the window leaves, newest first.
    const due = reorder ? (held.some(expired) ? held : []) : held.filter(expired)
    const candidates = [...free, ...due]
    if (candidates.length === 0) return undefined
    if (reorder && due.length > 0) {
      const newest = due.reduce((a, b) => (b.seq > a.seq ? b : a))
      if (held.some(other => other.seq < newest.seq)) this.#d.delivery?.outOfOrderSent()
      return newest
    }
    return candidates.reduce((a, b) => (b.seq < a.seq ? b : a))
  }

  /** Wakes the drain when the oldest held event is due. */
  #scheduleRelease(): void {
    const hold = this.#d.chaos?.holdFor() ?? 0
    if (hold <= 0 || this.#release !== null || this.#stopping) return
    let next = Infinity
    for (const item of this.outbox.list()) {
      if (!CHAOS_CLASSES.has(item.class)) continue
      next = Math.min(next, (this.#queuedAt.get(item.seq) ?? 0) + hold)
    }
    if (!Number.isFinite(next)) return
    this.#release = setTimeout(() => {
      this.#release = null
      void this.drain()
    }, Math.max(50, next - Date.now()))
    this.#release.unref()
  }

  #scheduleRetry(): void {
    if (this.#retry !== null || this.#stopping) return
    this.#retry = setTimeout(() => {
      this.#retry = null
      void this.drain()
    }, 1000)
    this.#retry.unref()
  }

  /** Validates against the contract, persists, then tries to send. Returns the outbox `seq`, or `null` when rejected. */
  #emit(cls: OutboxClass, kind: TopicKind, type: string, data: unknown, time: string, options: { name?: AnyCommandName, correlation?: Uint8Array | null } = {}): number | null {
    const topic = buildTopic(this.#d.pointId, kind, options.name)
    const schema = eventSchemaForTopic(kind, options.name)
    const candidate = makeEvent({ type, source: this.#source, data, seq: 1, time, sentAt: time })
    const check = schema?.safeParse(candidate)
    if (check === undefined || !check.success) {
      const issues = check?.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.code}`).join('; ')
      this.#d.log.error('event rejected by the contract schema', { type, issues })
      return null
    }
    const spec = TOPIC_SPECS[kind]
    const { item, dropped } = this.outbox.enqueue({
      class: cls,
      topic,
      qos: spec.qos,
      retain: spec.retain,
      type,
      time,
      correlation: options.correlation == null ? null : Buffer.from(options.correlation).toString('base64'),
      data,
    })
    this.#queuedAt.set(item.seq, Date.now())
    for (const gone of dropped) {
      this.#queuedAt.delete(gone.seq)
      this.#settleResponse(gone.seq)
    }
    if (dropped.length > 0 && this.outbox.dropped % 100 === 1) {
      this.#d.log.warn('outbox is full: dropped events', { total: this.outbox.dropped, lastClass: dropped.at(-1)?.class })
    }
    if (this.#d.link.connected) void this.drain()
    return item.seq
  }

  #onConnect(): void {
    this.#d.link.subscribe(edgeSubscriptionFilters(this.#d.pointId)).catch((error: unknown) => {
      this.#d.log.error('subscription failed', { error: error instanceof Error ? error.message : 'unknown' })
    })
    this.publishState(true)
    this.publishInventory()
    void this.drain()
  }

  // ------------------------------------------------------------------ state, inventory, observations, health, telemetry

  /** Retained `inventory` of the point (contract v0.2): on connect and whenever cameras or applied zones change. */
  publishInventory(): void {
    const point = this.#d.point
    if (point === undefined) return
    let inventory
    try {
      inventory = point.inventory()
    }
    catch (error) {
      this.#d.log.error('inventory could not be built', { error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' })
      return
    }
    this.#emit('inventory', 'inventory', MESSAGE_TYPES.inventory, inventory, this.#d.clock().toISOString())
  }

  /** One closed observation period of one zone (contract v0.2). QoS 1 through the outbox: store and forward. */
  publishObservations(observations: Observations): void {
    if (this.#stopping) return
    this.#emit('observations', 'obs', MESSAGE_TYPES.observations, observations, observations.periodEnd)
  }

  /** One `evt/update` event of the edge update. QoS 1 through the outbox. */
  #emitUpdate(status: UpdateStatus): void {
    this.#emit('update', 'update', MESSAGE_TYPES.update, status, status.at)
  }

  publishState(online: boolean): void {
    const versions = this.#versions()
    const state: EdgeState = {
      online,
      softwareVersion: versions.software,
      modelVersion: versions.model,
      rulesVersion: versions.rules,
      zonesVersion: this.#zonesVersion(),
      bootId: this.#bootId,
      uptimeSec: Math.floor((performance.now() - this.#bootMonotonic) / 1000),
      cameras: [...this.#cameras].slice(0, 8).map(([cameraId, up]) => ({ cameraId, online: up })),
      queuedEvents: this.outbox.length,
    }
    this.#emit('state', 'state', MESSAGE_TYPES.state, state, this.#d.clock().toISOString())
  }

  /** ONVIF mode: reachability and image health of one camera changed. */
  #onCameraChange(change: CameraChange): void {
    if (this.#stopping) return
    const before = this.#cameras.get(change.cameraId)
    this.#cameras.set(change.cameraId, change.online)
    if (change.health !== null) this.#health(change.cameraId, change.health.status, change.health.reason)
    if (before !== change.online) this.publishState(true)
  }

  /**
   * World mode: compares the cameras of the world with the last poll. A camera that goes or returns gives a
   * health event. ONVIF mode: the camera links report their changes, so there is nothing to poll.
   */
  pollCameras(report: boolean): void {
    if (this.#d.cameras !== undefined) return
    const present = new Map<string, string>()
    for (const camera of this.#d.simulation.world.cameras) {
      const contractId = toContractCameraId(camera.id, this.#d.pointId)
      if (contractId === null) {
        if (!this.#skippedCameras.has(camera.id)) {
          this.#skippedCameras.add(camera.id)
          this.#d.log.warn('camera has no contract id and is not reported', { cameraId: camera.id })
        }
        continue
      }
      present.set(contractId, camera.id)
    }
    let changed = false
    for (const contractId of present.keys()) {
      if (this.#cameras.get(contractId) !== true) {
        const known = this.#cameras.has(contractId)
        this.#cameras.set(contractId, true)
        changed = changed || known
        if (known && report) this.#health(contractId, 'ok', null)
      }
    }
    for (const [contractId, up] of this.#cameras) {
      if (up && !present.has(contractId)) {
        this.#cameras.set(contractId, false)
        changed = true
        if (report) this.#health(contractId, 'down', 'video_loss')
      }
    }
    if (changed && report) this.publishState(true)
  }

  #health(cameraId: string, status: Health['status'], reason: Health['reason']): void {
    const observedAt = this.#d.clock().toISOString()
    this.#emit('health', 'health', MESSAGE_TYPES.health, { component: 'camera', cameraId, status, reason, observedAt }, observedAt)
  }

  /** Health of the `energy`, `link` or `edge` component. Sent only when the status or the reason changes. */
  #componentHealthChange(component: 'energy' | 'link' | 'edge', status: Health['status'], reason: Health['reason']): void {
    const key = `${status}:${reason ?? ''}`
    const before = this.#componentHealth.get(component)
    // Nothing to report at the start while a component is fine.
    if (before === key || (before === undefined && status === 'ok')) return
    this.#componentHealth.set(component, key)
    const observedAt = this.#d.clock().toISOString()
    this.#emit('health', 'health', MESSAGE_TYPES.health, { component, cameraId: null, status, reason, observedAt }, observedAt)
  }

  /** Checks the components the simulator knows: battery, link round trip, edge restart, clock skew, temperature. */
  #checkComponents(batteryPct: number, latencyMs: number | null, edgeTempC: number, uptimeMs: number): void {
    const energy = this.#componentHealth.get('energy') ?? 'ok:'
    if (batteryPct < HEALTH_LIMITS.batteryLowPct) this.#componentHealthChange('energy', 'degraded', 'battery_low')
    else if (batteryPct >= HEALTH_LIMITS.batteryOkPct || energy === 'ok:') this.#componentHealthChange('energy', 'ok', null)
    const link = this.#componentHealth.get('link') ?? 'ok:'
    if (latencyMs !== null && latencyMs > HEALTH_LIMITS.linkDegradedMs) this.#componentHealthChange('link', 'degraded', 'link_degraded')
    else if (latencyMs !== null && (latencyMs < HEALTH_LIMITS.linkOkMs || link === 'ok:')) this.#componentHealthChange('link', 'ok', null)
    const skew = Math.abs(this.#d.chaos?.clockOffsetMs ?? 0) > HEALTH_LIMITS.clockSkewMs
    if (skew) this.#componentHealthChange('edge', 'degraded', 'clock_skew')
    else if (edgeTempC > HEALTH_LIMITS.overheatC) this.#componentHealthChange('edge', 'degraded', 'edge_overheat')
    else if (this.#d.resume === true && uptimeMs < HEALTH_LIMITS.restartWindowMs) this.#componentHealthChange('edge', 'degraded', 'edge_restart')
    else this.#componentHealthChange('edge', 'ok', null)
  }

  sendTelemetry(): void {
    const clock = this.#d.clock()
    const look = this.#d.simulation.world.look.name
    const elapsedSec = (performance.now() - this.#lastTelemetry) / 1000
    this.#lastTelemetry = performance.now()
    const phase = (clock.getTime() / 1000) % 600
    const profile = this.#d.point?.profile() ?? null
    // With a profile: the solar model of the history at the real local hour (dust lowers it). Else the look model.
    const solarW = profile === null
      ? Math.round(SOLAR_W[look] * (0.95 + 0.05 * Math.sin(phase / 95)))
      : Math.round(solarPowerW(localHour(clock.getTime()), profile.solarFactor) * (look === 'dust' ? DUST_HAZE : 1))
    const loadW = profile === null ? Math.round(92 + 6 * Math.sin(phase / 40)) : Math.round(TELEMETRY.loadW + 6 * Math.sin(phase / 40))
    const capacityWh = profile === null ? BATTERY_WH : TELEMETRY.batteryWh
    const chaos = this.#d.chaos
    const sunW = chaos?.noSun === true ? 0 : solarW
    const floor = profile === null ? 20 : TELEMETRY.minBatteryPct
    this.#battery = Math.min(100, Math.max(floor, this.#battery + ((sunW - loadW) * elapsedSec / 3600 / capacityWh) * 100))
    if (chaos?.noSun === true && chaos.drainPctPerMin > 0) this.#battery = Math.max(3, this.#battery - (chaos.drainPctPerMin * elapsedSec) / 60)
    if (chaos?.batteryPct != null) this.#battery = chaos.batteryPct
    const latency = this.#d.link.latencyMs()
    const uptimeMs = performance.now() - this.#bootMonotonic
    const peakSolar = profile === null ? SOLAR_W.day : TELEMETRY.solarPeakW * profile.solarFactor
    const baseTemp = profile === null ? 32 : profile.edgeTempC - 10
    const edgeTempC = Math.round((baseTemp + 10 * (solarW / Math.max(1, peakSolar)) + 1.5 * Math.sin(phase / 60)) * 10) / 10
    const txKb = Math.round((this.#txBytes / 1024) * 10) / 10
    this.#txBytes = 0
    const storage = profile === null ? null : Math.min(100, Math.round((profile.storageUsedPct + this.outbox.length / 500) * 10) / 10)
    const telemetry: Telemetry = {
      batteryPct: Math.round(this.#battery * 10) / 10,
      solarW: sunW,
      loadW,
      link: { type: 'lte', latencyMs: latency === null ? null : Math.round(latency * 10) / 10 },
      edgeTempC,
      inferenceFps: 5,
      camerasOnline: [...this.#cameras.values()].filter(Boolean).length,
      queueLength: this.outbox.length,
      // The contract bounds the offset to one day: clamp it, so a large skew never drops the telemetry.
      clockOffsetMs: Math.max(-MAX_CLOCK_OFFSET_MS, Math.min(MAX_CLOCK_OFFSET_MS, Math.round(clock.getTime() - (this.#d.referenceNow?.() ?? Date.now())))),
      observedAt: clock.toISOString(),
      linkTxKb: txKb,
      storageUsedPct: storage,
      uptimeSec: Math.floor(uptimeMs / 1000),
    }
    this.#emit('telemetry', 'tel', MESSAGE_TYPES.telemetry, telemetry, telemetry.observedAt)
    this.#checkComponents(this.#battery, latency, edgeTempC, uptimeMs)
  }

  // ------------------------------------------------------------------ findings and evidence

  /** Called for every change of a finding: open, close, evidence ready. */
  onFinding(finding: Finding): void {
    const cameraId = toContractCameraId(finding.cameraId, this.#d.pointId)
    if (cameraId === null) {
      if (!this.#skippedCameras.has(finding.cameraId)) {
        this.#skippedCameras.add(finding.cameraId)
        this.#d.log.warn('finding of a camera without contract id is not reported', { cameraId: finding.cameraId })
      }
      return
    }
    let track = this.#tracks.get(finding.id)
    if (track === undefined) {
      // After a restart the tracker knows what the cloud already has: do not send it again.
      const resumed = this.#d.resume === true ? this.#d.delivery?.resume(finding.id) ?? null : null
      const versions = this.#versions()
      track = {
        cameraId,
        zoneId: this.#zoneContractId(finding.zoneId),
        modelVersion: versions.model,
        rulesVersion: versions.rules,
        condition: CONDITION_MAP[this.#d.simulation.world.look.name],
        capturedAt: resumed?.capturedAt ?? this.#d.clock().toISOString(),
        closedAt: null,
        openSent: resumed?.openAcked ?? false,
        closeSent: resumed?.closeAcked ?? false,
        started: new Set(resumed?.evidenceDone ?? []),
        files: {},
      }
      this.#d.delivery?.generated(finding.id)
      this.#d.delivery?.captured(finding.id, track.capturedAt)
      this.#tracks.set(finding.id, track)
      this.#trim()
    }
    if (!track.openSent) {
      track.openSent = true
      this.#emitFinding(finding, track, 'open')
    }
    if (finding.status === 'closed' && !track.closeSent) {
      track.closeSent = true
      track.closedAt = this.#d.clock().toISOString()
      this.#emitFinding(finding, track, 'closed')
    }
    for (const kind of ['thumbnail', 'clip'] as const) {
      if (finding.evidence[kind] && !track.started.has(kind)) {
        track.started.add(kind)
        void this.#processEvidence(finding, track, kind)
      }
    }
  }

  #zoneContractId(simZoneId: string | null): string | null {
    if (simZoneId === null) return null
    if (this.#d.point !== undefined) {
      const contractId = this.#d.point.zoneContractId(simZoneId)
      return contractId !== null && pointIdOfZone(contractId) === this.#d.pointId ? contractId : null
    }
    const id = this.#d.simulation.scenario.zones.find(zone => zone.id === simZoneId)?.contractId
    return id !== undefined && pointIdOfZone(id) === this.#d.pointId ? id : null
  }

  #emitFinding(finding: Finding, track: FindingTrack, status: 'open' | 'closed'): void {
    const evidence: EvidenceDescriptor = {
      thumbnail: status === 'closed' && track.files.thumbnail !== undefined ? track.files.thumbnail : null,
      clip: status === 'closed' && track.files.clip !== undefined ? { ...track.files.clip, durationMs: CLIP_SECONDS * 1000 } : null,
    }
    const data: ContractFinding = {
      findingId: finding.id,
      eventTypeId: EVENT_TYPE_MAP[finding.type],
      severity: SEVERITY_MAP[finding.severity],
      pointId: this.#d.pointId,
      cameraId: track.cameraId,
      zoneId: track.zoneId,
      capturedAt: track.capturedAt,
      confidence: confidenceFor(finding),
      condition: track.condition,
      frame: finding.frame,
      boxes: finding.boxes,
      anonymized: true,
      anonymizedAt: 'edge',
      evidence,
      status,
      closedAt: status === 'closed' ? track.closedAt : null,
      ...(finding.location === undefined ? {} : { location: finding.location }),
      ...(finding.groupSize === undefined ? {} : { groupSize: finding.groupSize }),
      modelVersion: track.modelVersion,
      rulesVersion: track.rulesVersion,
    }
    this.#emit('finding', 'finding', MESSAGE_TYPES.finding, data, status === 'closed' ? (track.closedAt ?? track.capturedAt) : track.capturedAt)
  }

  /** Hashes the file, publishes the manifest, then queues the upload (only with a cloud URL). */
  async #processEvidence(finding: Finding, track: FindingTrack, kind: EvidenceFileKind): Promise<void> {
    const path = this.#d.findings?.evidencePath(finding.id, kind) ?? null
    if (path === null) return
    try {
      const { sha256, bytes } = await hashFile(path)
      track.files[kind] = { sha256, bytes }
      const capturedUntil = kind === 'clip' ? new Date(Date.parse(track.capturedAt) + CLIP_SECONDS * 1000).toISOString() : track.capturedAt
      const manifest = {
        findingId: finding.id,
        pointId: this.#d.pointId,
        cameraId: track.cameraId,
        files: [{ kind, sha256, bytes, capturedAt: track.capturedAt, capturedUntil }],
      }
      this.#emit('evidence', 'evidence', MESSAGE_TYPES.evidence, manifest, this.#d.clock().toISOString())
      if (this.#d.uploader !== null) {
        // evidence_tamper: the manifest above carries the true hash; the file that leaves has one byte changed.
        const uploadPath = this.#d.chaos?.takeTamper(kind) === true
          ? writeTamperedCopy(path, join(this.#d.dataDir, 'edge', 'tampered'), `${finding.id}-${kind}`)
          : path
        this.#d.uploader.enqueue({ findingId: finding.id, kind, path: uploadPath, sha256, bytes })
        void this.#d.uploader.runDue()
      }
    }
    catch (error) {
      this.#d.log.error('evidence processing failed', { findingId: finding.id, kind, error: error instanceof Error ? error.message : 'unknown' })
    }
  }

  #trim(): void {
    while (this.#tracks.size > MAX_TRACKED_FINDINGS) {
      const oldest = this.#tracks.keys().next()
      if (oldest.done) return
      this.#tracks.delete(oldest.value)
    }
  }

  // ------------------------------------------------------------------ desired configuration

  /** `cfg/zones` or `cfg/rules`: validate, apply to the point, store, acknowledge. */
  #onConfig(kind: 'zones' | 'rules', message: IncomingMessage): void {
    const at = this.#d.clock().toISOString()
    const point = this.#d.point
    const outcome = kind === 'zones'
      ? this.#config.applyZones(message.payload, point === undefined ? undefined : config => point.applyZones(config))
      : this.#config.applyRules(message.payload, point === undefined ? undefined : config => point.applyRules(config))
    const command = `cfg.${kind}`
    if (outcome.kind === 'ignored') {
      this.#audit.append({ at, requestId: null, command, cameraId: null, issuedBy: null, verified: false, outcome: 'ignored', status: null, errorCode: null, reason: outcome.reason })
      return
    }
    const { ack } = outcome
    this.#audit.append({
      at,
      requestId: null,
      command,
      cameraId: null,
      issuedBy: null,
      verified: false,
      outcome: ack.status === 'applied' ? 'accepted' : 'rejected',
      status: ack.status === 'applied' ? 'ok' : ack.status,
      errorCode: null,
      reason: `${kind} version ${ack.version}`,
    })
    this.#emit('ack', 'cfg_ack', MESSAGE_TYPES.cfgAck, { ...ack, appliedAt: at }, at)
    // With a point, its inventory listener publishes the new inventory and state. Without one, only the state.
    if (ack.status === 'applied' && point === undefined) this.publishState(true)
  }

  // ------------------------------------------------------------------ commands

  /**
   * Queues a command response. The promise resolves when the broker confirmed it, when it left the outbox
   * unsent (bound, stop) or after `RESPONSE_PUBLISH_WAIT_MS`. It never rejects.
   */
  #respond(name: AnyCommandName, data: CommandResponseData, correlation: Uint8Array | null): Promise<void> {
    const seq = this.#emit('response', 'cmd_res', RESPONSE_TYPES[name], data, data.completedAt, { name, correlation })
    // `null`: refused by the schema. Not queued any more: already confirmed or dropped (a guard: `drain` awaits the link).
    if (seq === null || !this.#queuedAt.has(seq) || this.#stopping) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.#settleResponse(seq), RESPONSE_PUBLISH_WAIT_MS)
      timer.unref()
      this.#responseWaiters.set(seq, { resolve, timer })
    })
  }

  /** Releases the waiter of one response, if any. */
  #settleResponse(seq: number): void {
    const waiter = this.#responseWaiters.get(seq)
    if (waiter === undefined) return
    this.#responseWaiters.delete(seq)
    clearTimeout(waiter.timer)
    waiter.resolve()
  }

  #settleAllResponses(): void {
    for (const seq of [...this.#responseWaiters.keys()]) this.#settleResponse(seq)
  }
}

async function hashFile(path: string): Promise<{ sha256: string, bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer
    hash.update(buffer)
    bytes += buffer.length
  }
  return { sha256: hash.digest('hex'), bytes }
}

/** Identifier and status of a finding message of the outbox, or `null` for any other payload. */
function findingRef(data: unknown): { findingId: string, status: 'open' | 'closed' } | null {
  if (typeof data !== 'object' || data === null) return null
  const { findingId, status } = data as { findingId?: unknown, status?: unknown }
  if (typeof findingId !== 'string' || (status !== 'open' && status !== 'closed')) return null
  return { findingId, status }
}

/** Copies the file with one byte flipped in the middle (same size). Returns the path of the copy. */
export function writeTamperedCopy(path: string, dir: string, name: string): string {
  const bytes = readFileSync(path)
  const at = Math.floor(bytes.length / 2)
  bytes[at] = (bytes[at] ?? 0) ^ 0xff
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const target = join(dir, name)
  writeFileSync(target, bytes, { mode: 0o600 })
  return target
}
