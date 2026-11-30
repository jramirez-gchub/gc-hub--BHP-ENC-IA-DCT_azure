/**
 * Update component of the GC-HUB edge module (edge update, ADR 0028).
 *
 * Input: the retained `cfg/release` of the point with its detached JWS (MQTT 5 user property `jws`). The edge checks
 * the contract schema, the source, the point, the signature (release key, not the command key) and the `sequence`:
 *   - lower than the last accepted one: `rejected` / `stale_sequence` (an old signed release cannot install an old version);
 *   - equal: ignored without an event (the retained message comes back after every reconnect and restart);
 *   - higher: accepted. Its progress goes out as `evt/update` events through the outbox.
 * Phases: received -> waiting (battery below `minBatteryPct` or before `notBefore`) -> downloading -> verifying ->
 * installing -> health_check -> applied | rolled_back (health_check_failed) | failed (download_failed, hash_mismatch,
 * storage_full, internal).
 *
 * A/B slots: `<dataDir>/edge/release/slots/{a,b}/` hold the artifacts of a release and its `manifest.json`. The install
 * writes the inactive slot, switches the active slot in `state.json` and asks the supervisor to restart the edge, so
 * the new version runs. The new run reads `state.json` and runs the health check (MQTT link up, 1 camera online or
 * more, model artifact intact, fault `update_health_fails` off) within 120 s. Pass: `applied`, the previous slot stays
 * as fallback. Fail: the previous slot is active again, `rolled_back`, and one more restart.
 * A restart during a download resumes it: the release in progress is in `state.json` and the `.part` files stay.
 * Every accepted or rejected release and every final outcome goes to the edge audit log. No token is logged.
 */
import { createHash } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CLOUD_SOURCE,
  cfgReleaseEventSchema,
  JWS_USER_PROPERTY,
  parseEvent,
  releaseConfigSchema,
  UPDATE_ERROR_CODES,
  verifyRelease,
} from '@gchub/edge-contract'
import type { ReleaseConfig, UpdateErrorCode, UpdatePhase, UpdateStatus } from '@gchub/edge-contract'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'
import type { AuditLog } from './audit.ts'
import type { IncomingMessage } from './link.ts'
import { hashFile } from './release-downloader.ts'
import type { DownloadOutcome, ReleaseArtifactRef } from './release-downloader.ts'

export const SLOTS = ['a', 'b'] as const
export type Slot = (typeof SLOTS)[number]
const PENDING_PHASES = ['received', 'waiting', 'downloading', 'verifying', 'installing', 'health_check'] as const
type PendingPhase = (typeof PENDING_PHASES)[number]
const FINAL_PHASES = ['applied', 'rolled_back', 'rejected', 'failed'] as const

/** Health check window and polling, re-check of the conditions. Tests pass short values. */
export interface UpdateTiming { healthTimeoutMs: number, healthPollMs: number, recheckMs: number }
export const UPDATE_TIMING: Readonly<UpdateTiming> = { healthTimeoutMs: 120_000, healthPollMs: 2000, recheckMs: 15_000 }

const versionText = z.string().min(1).max(40)
const slotRefSchema = z.strictObject({
  slot: z.enum(SLOTS),
  releaseId: z.uuid(),
  sequence: z.number().int().min(1),
  softwareVersion: versionText,
  modelVersion: versionText,
})
export type SlotRef = z.infer<typeof slotRefSchema>

const stateSchema = z.strictObject({
  /** Release that runs now, or `null`: the versions of the faena manifest (no release installed yet). */
  active: slotRefSchema.nullable(),
  /** Fallback of a failed health check: the release that ran before (`null`: the manifest versions). */
  previous: slotRefSchema.nullable(),
  /** Highest accepted `sequence`. 0: none. */
  lastSequence: z.number().int().min(0),
  /** Release in progress. */
  pending: z.strictObject({
    release: releaseConfigSchema,
    phase: z.enum(PENDING_PHASES),
    targetSlot: z.enum(SLOTS),
  }).nullable(),
  /** Outcome of the last release that ended (for the console). */
  last: z.strictObject({
    releaseId: z.uuid(),
    sequence: z.number().int().min(1),
    phase: z.enum(FINAL_PHASES),
    errorCode: z.enum(UPDATE_ERROR_CODES).nullable(),
    at: z.string().min(1).max(40),
  }).nullable(),
})
export type UpdaterState = z.infer<typeof stateSchema>

const EMPTY_STATE: UpdaterState = { active: null, previous: null, lastSequence: 0, pending: null, last: null }

export interface Versions { software: string, model: string }

export interface ReleaseView {
  activeSoftware: string
  activeModel: string
  /** Active slot, or `null` when no release was installed. */
  slot: Slot | null
  /** Phase of the release in progress, or of the last one that ended. */
  phase: UpdatePhase | null
  sequence: number | null
}

export interface UpdaterDeps {
  pointId: string
  dataDir: string
  /** Release public key. `null` (file missing) or no `downloader` (no cloud URL or token): every release is ignored. */
  publicKey: KeyObject | null
  downloader: { download: (request: { releaseId: string, artifact: ReleaseArtifactRef, dir: string, onProgress?: (bytes: number) => void, shouldStop?: () => boolean, signal?: AbortSignal }) => Promise<DownloadOutcome> } | null
  /** Edge wall clock (for `notBefore` and the event times). */
  clock: () => Date
  /** Queues one `evt/update` event (outbox). */
  emit: (status: UpdateStatus) => void
  audit: AuditLog
  log: Logger
  /** Versions of the faena manifest: what runs when no release is active. */
  baseVersions: () => Versions
  /** Battery charge now, in percent. */
  battery: () => number
  /** Facts of the health check. */
  health: () => { linkConnected: boolean, camerasOnline: number }
  /** Fault `update_health_fails`. */
  healthFails: () => boolean
  /** Restarts the edge so another version runs. `null`: no supervisor (tests): the work goes on in place. */
  restart: (() => void) | null
  /** The active versions changed (install, rollback) or were read at the start. `null`: the manifest versions. */
  setActiveVersions: (versions: Versions | null) => void
  /** A release ended as applied or rolled back: publish inventory and state again. */
  republish: () => void
  timing?: Partial<UpdateTiming>
}

type Step = 'continue' | 'pause'

export class Updater {
  readonly #d: UpdaterDeps
  readonly #timing: UpdateTiming
  readonly #dir: string
  readonly #stateFile: string
  #state: UpdaterState
  #stopped = false
  #started = false
  #running: Promise<void> | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #abort = new AbortController()
  /** Phase already announced by this run (a new run announces the current phase again). */
  #announced: PendingPhase | null = null
  #progressStep = 0
  #healthPolls = 0
  #warnedDisabled = false
  /** A higher release that came while another one is in progress. Handled after it. */
  #next: IncomingMessage | null = null

  constructor(deps: UpdaterDeps) {
    this.#d = deps
    this.#timing = { ...UPDATE_TIMING, ...deps.timing }
    this.#dir = join(deps.dataDir, 'edge', 'release')
    this.#stateFile = join(this.#dir, 'state.json')
    this.#state = readUpdaterState(deps.dataDir)
    deps.setActiveVersions(this.#activeVersions())
  }

  get enabled(): boolean { return this.#d.publicKey !== null && this.#d.downloader !== null }

  /** Copy of the persisted state (tests and console). */
  get state(): UpdaterState { return structuredClone(this.#state) }

  /** Resumes a release in progress (after a restart). */
  start(): void {
    if (this.#started || this.#stopped) return
    this.#started = true
    if (this.#state.pending !== null && this.enabled) this.#kick()
  }

  /** Stops timers and the download in flight, and waits for the current step. The `.part` files stay. */
  async stop(): Promise<void> {
    this.#stopped = true
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
    this.#abort.abort()
    await this.#running
  }

  view(): ReleaseView {
    return releaseViewOf(this.#state, this.#d.baseVersions())
  }

  // ------------------------------------------------------------------ input

  /** One `cfg/release` message of the own point. Never throws. */
  handle(message: IncomingMessage): void {
    if (this.#stopped) return
    if (!this.enabled) {
      if (!this.#warnedDisabled) {
        this.#warnedDisabled = true
        this.#d.log.warn('edge update is not available: release key or cloud access missing; releases are ignored', { point: this.#d.pointId })
      }
      return
    }
    const at = this.#d.clock().toISOString()
    const parsed = parseEvent(cfgReleaseEventSchema, message.payload)
    if (!parsed.ok) {
      this.#d.log.warn('invalid release message ignored', { reason: parsed.reason })
      this.#audit({ at, requestId: null, verified: false, outcome: 'ignored', status: null, errorCode: null, reason: `invalid release: ${parsed.reason}` })
      return
    }
    const event = parsed.event
    const release: ReleaseConfig = event.data
    const reject = (errorCode: UpdateErrorCode, reason: string, verified: boolean): void => {
      this.#audit({ at, requestId: release.releaseId, verified, outcome: 'rejected', status: 'rejected', errorCode, reason: `release ${release.sequence}: ${reason}` })
      // An unverified message only reaches the local audit: an `evt/update` with its releaseId and sequence would let a
      // forged copy of a real release mark that release `rejected` in the cloud (security review, finding 1).
      if (verified) this.#emit(release, 'rejected', null, errorCode)
      else this.#d.log.warn('unverified release refused', { errorCode })
    }
    if (event.source !== CLOUD_SOURCE) return reject('bad_signature', 'unexpected source', false)
    if (release.pointId !== this.#d.pointId) return reject('wrong_point', 'release of another point', false)
    const jws = message.userProperties[JWS_USER_PROPERTY]
    if (typeof jws !== 'string') return reject('bad_signature', 'missing signature', false)
    // The signature covers the event as the cloud sent it: verify the raw JSON, not the parsed copy.
    let raw: unknown
    try {
      raw = JSON.parse(Buffer.from(message.payload).toString('utf8'))
    }
    catch {
      return reject('bad_signature', 'unreadable payload', false)
    }
    const key = this.#d.publicKey
    if (key === null || !verifyRelease(raw, jws, key).ok) return reject('bad_signature', 'verification failed', false)
    const last = this.#state.lastSequence
    // The same release again (retained message after a reconnect or a restart): nothing to do.
    if (release.sequence === last) return
    if (release.sequence < last) return reject('stale_sequence', `sequence not higher than ${last}`, true)
    if (this.#state.pending !== null) {
      // One release at a time: the newest one waits until the current one ends.
      if (this.#next === null || sequenceOf(this.#next) < release.sequence) this.#next = message
      return
    }
    const active = this.#state.active
    const target: Slot = active === null ? 'a' : active.slot === 'a' ? 'b' : 'a'
    try {
      this.#save({ ...this.#state, lastSequence: release.sequence, pending: { release, phase: 'received', targetSlot: target } })
    }
    catch {
      this.#d.log.error('release state could not be stored', { releaseId: release.releaseId })
      this.#audit({ at, requestId: release.releaseId, verified: true, outcome: 'rejected', status: 'failed', errorCode: 'storage_full', reason: `release ${release.sequence}: state not stored` })
      this.#emit(release, 'failed', null, 'storage_full')
      return
    }
    this.#audit({ at, requestId: release.releaseId, verified: true, outcome: 'accepted', status: null, errorCode: null, reason: `release ${release.sequence}: ${release.software.version} ${release.model.version}` })
    this.#d.log.info('release accepted', { releaseId: release.releaseId, sequence: release.sequence, software: release.software.version, model: release.model.version })
    this.#announced = null
    this.#progressStep = 0
    this.#kick()
  }

  // ------------------------------------------------------------------ work loop

  #kick(): void {
    if (this.#stopped || this.#running !== null) return
    this.#running = this.#run().finally(() => {
      this.#running = null
      this.#afterRun()
    })
  }

  #afterRun(): void {
    if (this.#stopped || this.#state.pending !== null || this.#next === null) return
    const next = this.#next
    this.#next = null
    this.handle(next)
  }

  #schedule(ms: number): void {
    if (this.#stopped) return
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#kick()
    }, ms)
    this.#timer.unref()
  }

  async #run(): Promise<void> {
    while (!this.#stopped) {
      const pending = this.#state.pending
      if (pending === null) return
      let step: Step
      try {
        step = await this.#step(pending)
      }
      catch (error) {
        this.#d.log.error('release step failed', { phase: pending.phase, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' })
        this.#finishFailed(pending.release, isNoSpace(error) ? 'storage_full' : 'internal')
        return
      }
      if (step === 'pause') return
    }
  }

  #announce(phase: PendingPhase, release: ReleaseConfig, progressPct: number | null = null): void {
    if (this.#announced === phase) return
    this.#announced = phase
    this.#emit(release, phase, progressPct, null)
  }

  #setPhase(phase: PendingPhase): void {
    const pending = this.#state.pending
    if (pending === null) return
    this.#save({ ...this.#state, pending: { ...pending, phase } })
  }

  async #step(pending: NonNullable<UpdaterState['pending']>): Promise<Step> {
    const { release } = pending
    switch (pending.phase) {
      case 'received':
      case 'waiting': {
        if (pending.phase === 'received') this.#announce('received', release)
        const blocked = this.#blocked(release)
        if (blocked !== null) {
          if (pending.phase !== 'waiting') this.#setPhase('waiting')
          if (this.#announced !== 'waiting') this.#d.log.info('release waits for its conditions', { releaseId: release.releaseId, reason: blocked })
          this.#announce('waiting', release)
          this.#schedule(this.#timing.recheckMs)
          return 'pause'
        }
        this.#setPhase('downloading')
        return 'continue'
      }
      case 'downloading':
        return this.#download(release)
      case 'verifying': {
        this.#announce('verifying', release)
        for (const part of [release.software, release.model]) {
          const check = await hashFile(join(this.#downloadDir(release), part.artifact.name))
          if (check === null || check.bytes !== part.artifact.bytes || check.sha256 !== part.artifact.sha256) {
            rmSync(this.#downloadDir(release), { recursive: true, force: true })
            this.#finishFailed(release, 'hash_mismatch')
            return 'pause'
          }
        }
        this.#setPhase('installing')
        return 'continue'
      }
      case 'installing':
        return this.#install(release, pending.targetSlot)
      case 'health_check':
        return this.#healthCheck(release)
    }
  }

  /** Reason the release must wait, or `null`. */
  #blocked(release: ReleaseConfig): string | null {
    if (this.#d.battery() < release.conditions.minBatteryPct) return 'battery'
    const notBefore = release.conditions.notBefore
    if (notBefore !== null && this.#d.clock().getTime() < Date.parse(notBefore)) return 'not_before'
    return null
  }

  #downloadDir(release: ReleaseConfig): string {
    return join(this.#dir, 'download', release.releaseId)
  }

  #slotDir(slot: Slot): string {
    return join(this.#dir, 'slots', slot)
  }

  async #download(release: ReleaseConfig): Promise<Step> {
    const downloader = this.#d.downloader
    if (downloader === null) return 'pause'
    const parts = [release.software.artifact, release.model.artifact]
    const total = parts.reduce((sum, a) => sum + a.bytes, 0)
    const dir = this.#downloadDir(release)
    const done = new Map<string, number>()
    const pct = (): number => Math.min(100, Math.floor((100 * [...done.values()].reduce((a, b) => a + b, 0)) / total))
    for (const artifact of parts) done.set(artifact.name, existingBytes(dir, artifact.name))
    this.#progressStep = Math.floor(pct() / 25)
    this.#announce('downloading', release, pct())
    for (const artifact of parts) {
      const outcome = await downloader.download({
        releaseId: release.releaseId,
        artifact,
        dir,
        signal: this.#abort.signal,
        shouldStop: () => this.#stopped,
        onProgress: (bytes) => {
          done.set(artifact.name, bytes)
          const now = pct()
          const step = Math.floor(now / 25)
          // One event per 25 %: the cloud sees the progress, the link is not flooded.
          if (step > this.#progressStep && now < 100) {
            this.#progressStep = step
            this.#emit(release, 'downloading', step * 25, null)
          }
        },
      })
      // The edge stops (restart): the next run resumes from the `.part` files.
      if (this.#stopped) return 'pause'
      if (outcome.kind === 'ok') {
        done.set(artifact.name, artifact.bytes)
        continue
      }
      this.#finishFailed(release, outcome.kind)
      return 'pause'
    }
    this.#setPhase('verifying')
    return 'continue'
  }

  async #install(release: ReleaseConfig, target: Slot): Promise<Step> {
    this.#announce('installing', release)
    const slotDir = this.#slotDir(target)
    const source = this.#downloadDir(release)
    mkdirSync(slotDir, { recursive: true, mode: 0o700 })
    const manifestFile = join(slotDir, 'manifest.json')
    // The slot may hold an older release: its manifest goes first, so a half-written slot is never taken for it.
    rmSync(manifestFile, { force: true })
    for (const part of [release.software, release.model]) {
      const from = join(source, part.artifact.name)
      const to = join(slotDir, part.artifact.name)
      try {
        renameSync(from, to)
      }
      catch {
        // After a restart in this phase the file may already be in the slot. The check below decides.
      }
      const check = await hashFile(to)
      if (check === null || check.sha256 !== part.artifact.sha256 || check.bytes !== part.artifact.bytes) {
        this.#finishFailed(release, 'hash_mismatch')
        return 'pause'
      }
    }
    writeFileSync(`${manifestFile}.tmp`, JSON.stringify({ releaseId: release.releaseId, sequence: release.sequence, software: release.software, model: release.model, installedAt: this.#d.clock().toISOString() }), { mode: 0o600 })
    renameSync(`${manifestFile}.tmp`, manifestFile)
    // Old artifacts of the slot that the new release does not use.
    rmSync(source, { recursive: true, force: true })
    const pending = this.#state.pending
    if (pending === null) return 'pause'
    const next: SlotRef = { slot: target, releaseId: release.releaseId, sequence: release.sequence, softwareVersion: release.software.version, modelVersion: release.model.version }
    // One write switches the slot and moves on to the health check: a crash leaves one or the other, never half.
    this.#save({ ...this.#state, active: next, previous: this.#state.active, pending: { ...pending, phase: 'health_check' } })
    this.#d.setActiveVersions(this.#activeVersions())
    this.#d.log.info('release installed: restarting the edge', { releaseId: release.releaseId, slot: target })
    this.#healthPolls = 0
    if (this.#d.restart === null) return 'continue'
    this.#d.restart()
    return 'pause'
  }

  #healthCheck(release: ReleaseConfig): Step {
    this.#announce('health_check', release)
    const active = this.#state.active
    // A fault or a damaged model fails at once; link and cameras get the whole window to come up.
    const hard = this.#d.healthFails() || active === null || !this.#modelIntact(active, release)
    const facts = this.#d.health()
    if (!hard && facts.linkConnected && facts.camerasOnline >= 1) {
      this.#commit(release)
      return 'continue'
    }
    this.#healthPolls++
    if (hard || this.#healthPolls * this.#timing.healthPollMs >= this.#timing.healthTimeoutMs) {
      this.#rollback(release)
      return 'pause'
    }
    this.#schedule(this.#timing.healthPollMs)
    return 'pause'
  }

  #modelIntact(active: SlotRef, release: ReleaseConfig): boolean {
    try {
      const bytes = readFileSync(join(this.#slotDir(active.slot), release.model.artifact.name))
      return bytes.length === release.model.artifact.bytes && sha256Hex(bytes) === release.model.artifact.sha256
    }
    catch {
      return false
    }
  }

  #commit(release: ReleaseConfig): void {
    const at = this.#d.clock().toISOString()
    this.#save({ ...this.#state, pending: null, last: { releaseId: release.releaseId, sequence: release.sequence, phase: 'applied', errorCode: null, at } })
    this.#announced = null
    this.#emit(release, 'applied', null, null)
    this.#audit({ at, requestId: release.releaseId, verified: true, outcome: 'accepted', status: 'ok', errorCode: null, reason: `release ${release.sequence} applied` })
    this.#d.log.info('release applied', { releaseId: release.releaseId, software: release.software.version, model: release.model.version })
    this.#d.republish()
  }

  #rollback(release: ReleaseConfig): void {
    const at = this.#d.clock().toISOString()
    this.#save({
      ...this.#state,
      active: this.#state.previous,
      previous: null,
      pending: null,
      last: { releaseId: release.releaseId, sequence: release.sequence, phase: 'rolled_back', errorCode: 'health_check_failed', at },
    })
    this.#announced = null
    // The old versions first: the event carries what runs after the rollback.
    this.#d.setActiveVersions(this.#activeVersions())
    this.#emit(release, 'rolled_back', null, 'health_check_failed')
    this.#audit({ at, requestId: release.releaseId, verified: true, outcome: 'accepted', status: 'failed', errorCode: 'health_check_failed', reason: `release ${release.sequence} rolled back` })
    this.#d.log.warn('release health check failed: rolled back', { releaseId: release.releaseId })
    this.#d.republish()
    this.#d.restart?.()
  }

  #finishFailed(release: ReleaseConfig, errorCode: UpdateErrorCode): void {
    const at = this.#d.clock().toISOString()
    try {
      this.#save({ ...this.#state, pending: null, last: { releaseId: release.releaseId, sequence: release.sequence, phase: 'failed', errorCode, at } })
    }
    catch {
      this.#state = { ...this.#state, pending: null }
    }
    this.#announced = null
    this.#emit(release, 'failed', null, errorCode)
    this.#audit({ at, requestId: release.releaseId, verified: true, outcome: 'accepted', status: 'failed', errorCode, reason: `release ${release.sequence} failed` })
    this.#d.log.warn('release failed', { releaseId: release.releaseId, errorCode })
  }

  // ------------------------------------------------------------------ helpers

  #activeVersions(): Versions | null {
    const active = this.#state.active
    return active === null ? null : { software: active.softwareVersion, model: active.modelVersion }
  }

  #emit(release: ReleaseConfig, phase: UpdatePhase, progressPct: number | null, errorCode: UpdateErrorCode | null): void {
    const versions = this.#activeVersions() ?? this.#d.baseVersions()
    this.#d.emit({
      releaseId: release.releaseId,
      sequence: release.sequence,
      phase,
      progressPct,
      errorCode,
      softwareVersion: versions.software,
      modelVersion: versions.model,
      at: this.#d.clock().toISOString(),
    })
  }

  #audit(entry: { at: string, requestId: string | null, verified: boolean, outcome: 'accepted' | 'rejected' | 'ignored', status: 'ok' | 'rejected' | 'failed' | null, errorCode: string | null, reason: string }): void {
    try {
      this.#d.audit.append({ ...entry, command: 'cfg.release', cameraId: null, issuedBy: null })
    }
    catch {
      this.#d.log.error('release audit entry could not be written')
    }
  }

  #save(state: UpdaterState): void {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    writeFileSync(`${this.#stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 })
    renameSync(`${this.#stateFile}.tmp`, this.#stateFile)
    this.#state = state
  }
}

/** The stored state, or an empty one when there is none or it does not validate. */
export function readUpdaterState(dataDir: string): UpdaterState {
  try {
    return stateSchema.parse(JSON.parse(readFileSync(join(dataDir, 'edge', 'release', 'state.json'), 'utf8')))
  }
  catch {
    return structuredClone(EMPTY_STATE)
  }
}

export function releaseViewOf(state: UpdaterState, base: Versions): ReleaseView {
  const active = state.active
  return {
    activeSoftware: active?.softwareVersion ?? base.software,
    activeModel: active?.modelVersion ?? base.model,
    slot: active?.slot ?? null,
    phase: state.pending?.phase ?? state.last?.phase ?? null,
    sequence: state.pending?.release.sequence ?? state.last?.sequence ?? null,
  }
}

function existingBytes(dir: string, name: string): number {
  for (const file of [join(dir, name), join(dir, `${name}.part`)]) {
    try {
      return statSync(file).size
    }
    catch {
      // Try the next one.
    }
  }
  return 0
}

function sequenceOf(message: IncomingMessage): number {
  const parsed = parseEvent(cfgReleaseEventSchema, message.payload)
  return parsed.ok ? parsed.event.data.sequence : 0
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function isNoSpace(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOSPC'
}
