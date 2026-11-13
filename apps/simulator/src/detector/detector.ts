/**
 * Simulated detector. There is no AI: the simulator knows the ground truth and creates the findings.
 * It samples the world 5 times per second, renders the cameras at low resolution only when a rule is
 * active, and keeps a finding per (type, person[, vehicle]) with a debounce.
 * PRIVACY: actor ids live only in the private maps of this module. A Finding never carries one.
 */
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { annotate } from '../render/annotate.ts'
import type { Annotation } from '../render/annotate.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { RenderTarget } from '../render/target.ts'
import { createEvidenceRecorder } from '../evidence/recorder.ts'
import type { EvidenceKind, EvidenceRecorder } from '../evidence/recorder.ts'
import type { Spawner } from '../evidence/spawner.ts'
import { createLedger } from '../ledger/ledger.ts'
import type { Ledger, LedgerEvent } from '../ledger/ledger.ts'
import type { Finding, FindingSeverity, FindingsStore, FindingType, SimContext } from '../runtime/context.ts'
import { EVENT_TYPE_MAP } from '../edge/mapping.ts'
import { TICK_HZ } from '../world/types.ts'
import type { World } from '../world/world.ts'
import { pointInPolygon } from '../world/zones.ts'
import { evaluateRules, SEVERITY } from './rules.ts'
import type { Condition } from './rules.ts'

/** The detector samples every 3rd tick: 5 samples per second. */
export const SAMPLE_EVERY_TICKS = 3
const SAMPLES_PER_SEC = TICK_HZ / SAMPLE_EVERY_TICKS
export const OPEN_AFTER_SAMPLES = Math.round(1 * SAMPLES_PER_SEC)
export const CLOSE_AFTER_SAMPLES = Math.round(2 * SAMPLES_PER_SEC)
/** Minimum visible pixels of a person (in the low-resolution pass) to count as seen. A person at 90 m is about 20 px. */
export const MIN_VISIBLE_PX = 16
/** After a finding closes, the same situation cannot open again for this long (simulated time). */
export const REOPEN_COOLDOWN_SEC = 30
export const MAX_FINDINGS = 500
export const DETECT_WIDTH = 480
/** People closer than this to the subject, with the same condition, belong to the same finding (group size). */
export const GROUP_RADIUS_M = 3

/**
 * Rules of the detector of a point (`cfg/rules` of the contract, Fase 10). A type that is not listed keeps its default:
 * enabled, with the severity of `SEVERITY`.
 */
export interface DetectorRules {
  enabled: Partial<Record<FindingType, boolean>>
  severity: Partial<Record<FindingType, FindingSeverity>>
}

export interface DetectorDeps {
  ledger?: Ledger
  /** Process spawner for ffmpeg. */
  spawn?: Spawner
  /** Limit of findings in memory. Default: `MAX_FINDINGS`. */
  maxFindings?: number
  /** Wall clock, used by the ledger only. */
  now?: () => Date
}

export type Detector = FindingsStore & {
  dispose(): Promise<void>
  /** Replaces the rules (`null` = defaults). Conditions of a disabled type close their open findings. */
  setRules(rules: DetectorRules | null): void
}

interface Track {
  hits: number
  misses: number
  finding: Finding | null
}

export function createDetector(ctx: SimContext, deps: DetectorDeps = {}): Detector {
  const { config, simulation, log } = ctx
  const ledger = deps.ledger ?? createLedger({ dir: join(config.dataDir, 'ledger'), now: deps.now, log })
  const evidence: EvidenceRecorder = createEvidenceRecorder({
    feeds: ctx.feeds,
    ffmpegPath: config.ffmpegPath,
    dir: join(config.dataDir, 'evidence'),
    log,
    spawn: deps.spawn,
  })

  const maxFindings = deps.maxFindings ?? MAX_FINDINGS
  const detectHeight = Math.max(1, Math.round((DETECT_WIDTH * config.height) / config.width))
  const scaleX = config.width / DETECT_WIDTH
  const scaleY = config.height / detectHeight
  const targets = new Map<string, RenderTarget>()
  /** Private: keys contain actor ids. */
  const tracks = new Map<string, Track>()
  /** Private: simulated time (s) until which a situation cannot open again. */
  const cooldownUntil = new Map<string, number>()
  /** Oldest first. */
  const findings: Finding[] = []
  const byId = new Map<string, Finding>()
  const listeners = new Set<(finding: Finding) => void>()
  let lastTick = 0
  let lastSimTime = simulation.world.simTime
  let rules: DetectorRules | null = null
  const enabled = (type: FindingType): boolean => rules?.enabled[type] ?? true
  const severityOf = (type: FindingType): FindingSeverity => rules?.severity[type] ?? SEVERITY[type]

  /**
   * Zone of a condition without its own zone (PPE, phone, proximity): the first zone around the person whose contract
   * lists the event type, else the first zone around the person with contract metadata, else none.
   */
  const zoneOf = (world: World, cond: Condition, x: number, y: number): string | null => {
    if (cond.zoneId !== null) return cond.zoneId
    const around = world.zoneConfigs.filter(z => z.contract !== undefined && pointInPolygon(world.zones.find(w => w.id === z.id)?.polygon ?? [], x, y))
    const eventType = EVENT_TYPE_MAP[cond.type]
    return (around.find(z => z.contract?.eventTypes.includes(eventType) === true) ?? around[0])?.id ?? null
  }

  const notify = (finding: Finding): void => {
    for (const listener of [...listeners]) {
      try {
        listener(finding)
      }
      catch (error) {
        log.error('finding listener failed', { error: error instanceof Error ? error.message : 'unknown' })
      }
    }
  }

  const ledgerLine = (event: LedgerEvent, finding: Finding, tick: number, simTime: string, kind?: EvidenceKind): void => {
    ledger.append({
      event,
      findingId: finding.id,
      type: finding.type,
      severity: finding.severity,
      point: finding.point,
      cameraId: finding.cameraId,
      zoneId: finding.zoneId,
      tick,
      simTime,
      ...(kind ? { evidence: kind } : {}),
    })
  }

  const scaleBox = (b: [number, number, number, number]): [number, number, number, number] => {
    const x = Math.max(0, Math.min(config.width - 1, Math.round(b[0] * scaleX)))
    const y = Math.max(0, Math.min(config.height - 1, Math.round(b[1] * scaleY)))
    const w = Math.max(1, Math.min(config.width - x, Math.round(b[2] * scaleX)))
    const h = Math.max(1, Math.min(config.height - y, Math.round(b[3] * scaleY)))
    return [x, y, w, h]
  }

  const trim = (): void => {
    while (findings.length > maxFindings) {
      const index = findings.findIndex(f => f.status === 'closed')
      if (index < 0) return
      const [dropped] = findings.splice(index, 1)
      byId.delete(dropped.id)
      evidence.remove(dropped.id)
    }
  }

  const open = (world: World, cond: Condition, cameraId: string, personBox: Annotation, vehicleBox: Annotation | undefined, conditions: readonly Condition[]): Finding => {
    const boxes: Finding['boxes'] = [{ kind: 'person', bbox: scaleBox(personBox.bbox) }]
    if (vehicleBox) boxes.push({ kind: 'vehicle', bbox: scaleBox(vehicleBox.bbox) })
    const subject = world.persons.find(p => p.id === cond.personId)
    const x = subject?.x ?? 0
    const y = subject?.y ?? 0
    // Anonymous count: the subject and the people near it with the same condition. No id leaves this function.
    let groupSize = 0
    for (const other of conditions) {
      if (other.type !== cond.type) continue
      const person = world.persons.find(p => p.id === other.personId)
      if (person !== undefined && Math.hypot(person.x - x, person.y - y) <= GROUP_RADIUS_M) groupSize++
    }
    const finding: Finding = {
      id: randomUUID(),
      type: cond.type,
      severity: severityOf(cond.type),
      point: world.scenario.point,
      cameraId,
      zoneId: zoneOf(world, cond, x, y),
      capturedAt: world.simTime,
      tick: world.tick,
      status: 'open',
      closedAtTick: null,
      boxes,
      frame: { width: config.width, height: config.height },
      evidence: { thumbnail: false, clip: false },
      location: { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 },
      groupSize: Math.min(20, Math.max(1, groupSize)),
      subjectVisiblePx: Math.round(personBox.visiblePx * scaleX * scaleY),
    }
    findings.push(finding)
    byId.set(finding.id, finding)
    ledgerLine('finding.opened', finding, world.tick, world.simTime)
    notify(finding)
    evidence.start(finding.id, cameraId, kind => {
      finding.evidence[kind] = true
      ledgerLine('evidence.ready', finding, simulation.world.tick, simulation.world.simTime, kind)
      notify(finding)
    })
    trim()
    return finding
  }

  const close = (finding: Finding, tick: number, simTime: string): void => {
    finding.status = 'closed'
    finding.closedAtTick = tick
    ledgerLine('finding.closed', finding, tick, simTime)
    notify(finding)
  }

  const sample = (world: World): void => {
    const conditions = evaluateRules(world).filter(c => enabled(c.type))
    const now = world.timeSec
    const keyOf = (c: Condition): string => `${c.type}|${c.personId}|${c.vehicleId ?? ''}`
    // Render only when a condition may open a finding. An open finding needs no camera (hysteresis).
    const candidates = conditions.filter(c => {
      const key = keyOf(c)
      return !tracks.get(key)?.finding && (cooldownUntil.get(key) ?? 0) <= now
    })
    let views: Map<string, Map<number, Annotation>> | null = null
    if (candidates.length > 0) {
      views = new Map()
      for (const camera of world.cameras) {
        let target = targets.get(camera.id)
        if (!target) {
          target = createRenderTarget(DETECT_WIDTH, detectHeight)
          targets.set(camera.id, target)
        }
        renderCamera(world, camera.id, target, { osd: false })
        views.set(camera.id, new Map(annotate(target).map(a => [a.id, a])))
      }
    }
    const seen = new Set<string>()
    for (const cond of conditions) {
      const key = keyOf(cond)
      seen.add(key)
      const existing = tracks.get(key)
      if (existing?.finding) {
        existing.misses = 0
        continue
      }
      if (!views || (cooldownUntil.get(key) ?? 0) > now) continue
      // Best view: the camera with the most visible pixels of the person.
      let bestCamera: string | null = null
      let best: Annotation | null = null
      for (const [cameraId, visible] of views) {
        const a = visible.get(cond.personId)
        if (a && a.visiblePx >= MIN_VISIBLE_PX && (!best || a.visiblePx > best.visiblePx)) {
          best = a
          bestCamera = cameraId
        }
      }
      if (!best || bestCamera === null) {
        tracks.delete(key) // the debounce needs continuous samples of a visible person
        continue
      }
      const track = existing ?? { hits: 0, misses: 0, finding: null }
      tracks.set(key, track)
      track.hits++
      if (track.hits >= OPEN_AFTER_SAMPLES) {
        const vehicle = cond.vehicleId === null ? undefined : views.get(bestCamera)?.get(cond.vehicleId)
        track.finding = open(world, cond, bestCamera, best, vehicle, conditions)
      }
    }
    for (const [key, track] of tracks) {
      if (seen.has(key)) continue
      track.misses++
      if (!track.finding) {
        tracks.delete(key)
      }
      else if (track.misses >= CLOSE_AFTER_SAMPLES) {
        close(track.finding, world.tick, world.simTime)
        cooldownUntil.set(key, now + REOPEN_COOLDOWN_SEC)
        tracks.delete(key)
      }
    }
    if (cooldownUntil.size > 256) {
      for (const [key, until] of cooldownUntil) if (until <= now) cooldownUntil.delete(key)
    }
  }

  const offTick = simulation.onTick(world => {
    lastTick = world.tick
    lastSimTime = world.simTime
    if (world.tick % SAMPLE_EVERY_TICKS !== 0) return
    sample(world)
  })

  // Actor ids are valid only inside one run: close everything and forget the maps.
  const offReset = simulation.onReset(() => {
    for (const track of tracks.values()) {
      if (!track.finding) continue
      evidence.cancel(track.finding.id)
      close(track.finding, lastTick, lastSimTime)
    }
    tracks.clear()
    cooldownUntil.clear()
    targets.clear()
    lastTick = 0
    lastSimTime = simulation.world.simTime
  })

  return {
    list: () => [...findings].reverse(),
    get: id => byId.get(id),
    evidencePath: (id, kind) => (byId.has(id) ? evidence.path(id, kind === 'thumbnail' ? 'thumbnail' : 'clip') : null),
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setRules(next) {
      rules = next === null ? null : { enabled: { ...next.enabled }, severity: { ...next.severity } }
    },
    async dispose() {
      offTick()
      offReset()
      evidence.dispose()
      listeners.clear()
      await ledger.close()
    },
  }
}
