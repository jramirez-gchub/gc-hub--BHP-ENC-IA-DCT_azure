// Ingestion of the I2 messages into the store (ADR 0020). Every message goes through the contract:
// parseTopic -> parseEvent (strict schema of the topic, size first) -> source check -> duplicates -> sequence.
// Message content is data: it is never evaluated, never rendered as HTML and never written to a log.
import type { AnyCommandName, CfgAck, CloudEvent, EdgeState, EvidenceManifest, Finding, Health, Inventory, Observations, StateMessage, Telemetry, UpdateStatus, Will } from '@gchub/edge-contract'
import type { CommandResponse } from './commands'
import { eventSchemaForTopic, expectedSource, parseEvent, parseTopic, SeenSet, SequenceGapDetector, TOPIC_SPECS } from '@gchub/edge-contract'
import type { StepMessage } from '../persistence/journal'
import type { TowerStore } from '../store/store'
import { applyFinding, applyHealth, applyInventory, applyManifest, applyObservations, applyState, applyTelemetry, count, edgeLog, ingestStats, noteSignal } from './live'
import { createLogThrottle } from './log-throttle'

export type IngestOutcome = 'accepted' | 'duplicate' | 'invalid' | 'rejected' | 'ignored'

export interface IngestorOptions {
  /** The store of the layer. */
  dataset: () => Promise<TowerStore>
  /** Cloud clock (wall clock, ms). Tests inject a fixed clock. */
  now?: () => number
  /** A validated command response of an edge (Fase 6). */
  onCommandResponse?: (pointId: string, name: AnyCommandName | undefined, response: CommandResponse) => void
  /** A validated configuration ack of an edge (Fase 6). */
  onCfgAck?: (ds: TowerStore, pointId: string, ack: CfgAck) => void
  /** A validated progress of a release of an edge (`evt/update`, ADR 0028). */
  onUpdate?: (ds: TowerStore, pointId: string, update: UpdateStatus) => void
}

export interface Ingestor {
  handle: (topic: string, payload: Uint8Array | string) => Promise<IngestOutcome>
  /** Writes the aggregated log lines whose interval ended (invalid messages, sequence gaps). */
  flushLogs: () => void
  /**
   * Forgets the message ids and sequences seen so far. After a stop of the ingestion (ADR 0025 section 3, point 4) the
   * message whose commit failed is in this memory but not in the database: its redelivery must reach the store, which
   * decides what is a duplicate (a finding by its id, a period by its zone and start).
   */
  resetDedup: () => void
  /**
   * The CloudEvent of the last message that `handle` parsed (ids and type only), or null when it was not a valid event.
   * The ingest chain reads it after the step, to name a quarantined message (persistence/journal.ts).
   */
  lastEvent: () => StepMessage | null
}

type EdgeEvent = CloudEvent<unknown>

export function createIngestor(options: IngestorOptions): Ingestor {
  const now = options.now ?? (() => Date.now())
  let seen = new SeenSet()
  let sequence = new SequenceGapDetector()
  const stats = ingestStats()
  // At most one line per minute per source for the frequent, low-value events (AGENTS.md §5.6: no log flooding).
  const throttled = createLogThrottle((action, data) => edgeLog(action, data), now)

  const invalid = (reason: string, data: Record<string, string | undefined> = {}): IngestOutcome => {
    count(stats.invalid, reason)
    throttled.note('edge_message_invalid', data.pointId ?? 'unknown', reason, data)
    return 'invalid'
  }
  const rejected = (reason: string, data: Record<string, string | undefined> = {}, security = false): IngestOutcome => {
    count(stats.rejected, reason)
    edgeLog(security ? 'edge_message_spoofed' : 'edge_message_rejected', { reason, ...data }, security ? 'security' : 'edge')
    return 'rejected'
  }

  let last: StepMessage | null = null

  async function handle(topic: string, payload: Uint8Array | string): Promise<IngestOutcome> {
    last = null
    stats.received++
    const parsed = parseTopic(topic)
    // The topic is not logged: only its parsed parts, which match fixed patterns.
    if (!parsed) return invalid('unknown_topic')
    const where = { pointId: parsed.pointId, kind: parsed.kind }
    if (TOPIC_SPECS[parsed.kind].direction !== 'edge_to_cloud') return rejected('wrong_direction', where)
    const schema = eventSchemaForTopic(parsed.kind, parsed.command)
    if (!schema) return invalid('unknown_topic', where)
    const result = parseEvent(schema, payload)
    // `detail` has field paths and issue codes only, never values (parseEvent).
    if (!result.ok) return invalid(result.reason, { ...where, detail: result.detail })
    const event = result.event as EdgeEvent
    last = { source: event.source, id: event.id, type: event.type, pointId: parsed.pointId }
    // Anti-spoofing: the broker ACL limits the topics of an edge; the source must match the topic too.
    if (event.source !== expectedSource(parsed)) return rejected('source_mismatch', where, true)
    const dataPoint = (event.data as { pointId?: unknown }).pointId
    if (dataPoint !== undefined && dataPoint !== parsed.pointId) return rejected('point_mismatch', where, true)
    if (seen.seen(event.source, event.id)) {
      stats.duplicates++
      return 'duplicate'
    }
    // DAT-08: gaps and reordering are recorded. The message itself is still applied.
    const order = sequence.observe(event.source, event.seq)
    if (order.kind === 'gap') {
      stats.gaps++
      stats.missing += order.missing
      throttled.note('edge_sequence_gap', event.source, 'gap', { expected: order.expected, received: order.seq, missing: order.missing })
    }
    else if (order.kind === 'reordered') {
      stats.reordered++
      throttled.note('edge_sequence_reordered', event.source, 'reordered', { received: order.seq, highest: order.highest })
    }

    const receivedWallMs = now()
    const ds = await options.dataset()
    const signalOf = (pointId: string) => noteSignal(ds, pointId, receivedWallMs)
    switch (parsed.kind) {
      case 'inventory':
        if (applyInventory(ds, event as CloudEvent<Inventory>, receivedWallMs) === 'full') return rejected('points_full', where)
        edgeLog('edge_inventory_applied', { pointId: parsed.pointId, cameras: (event.data as Inventory).cameras.length, zones: (event.data as Inventory).zones.length })
        break
      case 'obs': {
        const outcome = applyObservations(ds, event as CloudEvent<Observations>, receivedWallMs)
        // A replaced or a stale period is logged in aggregate: an edge that resends old periods writes 1 line a minute.
        if (outcome === 'replaced') throttled.note('edge_observations_replaced', parsed.pointId, 'replaced')
        if (outcome === 'stale') {
          count(stats.rejected, 'observations_stale')
          throttled.note('edge_observations_stale', parsed.pointId, 'stale')
          return 'rejected'
        }
        if (outcome !== 'merged' && outcome !== 'replaced') return rejected(`observations_${outcome}`, where)
        break
      }
      case 'finding': {
        const { outcome, finding } = applyFinding(ds, event as CloudEvent<Finding>, receivedWallMs)
        if (outcome === 'conflict' || outcome === 'unknown_point' || outcome === 'full') return rejected(outcome, where)
        if (outcome === 'created' && finding?.live) {
          if (finding.live.clockSkewSeconds !== null) {
            stats.clockSkew++
            edgeLog('edge_clock_skew', { pointId: finding.pointId, findingId: finding.id, skewSeconds: finding.live.clockSkewSeconds })
          }
          if (finding.publishedOnTime === false) stats.late++
          edgeLog('edge_finding_created', { pointId: finding.pointId, findingId: finding.id, code: finding.code, latencySeconds: finding.latencySeconds, zone: finding.live.zoneSource })
        }
        break
      }
      case 'evidence': {
        const outcome = applyManifest(ds, event as CloudEvent<EvidenceManifest>, receivedWallMs)
        if (outcome === 'conflict' || outcome === 'full') return rejected(`manifest_${outcome}`, where)
        break
      }
      case 'state': {
        const data = event.data as StateMessage
        // Sequence 0 is reserved for the Will. A Will payload with another sequence is not a Will.
        if (!('softwareVersion' in data) && event.seq !== 0) return rejected('will_sequence', where)
        const outcome = applyState(ds, event as CloudEvent<EdgeState | Will>, receivedWallMs, parsed.pointId)
        if (outcome === 'unknown_point') return rejected(outcome, where)
        if (outcome === 'deferred') {
          stats.ignored++
          return 'ignored'
        }
        break
      }
      case 'health': {
        const outcome = applyHealth(ds, event as CloudEvent<Health>, receivedWallMs, parsed.pointId)
        if (outcome === 'unknown_point') return rejected('unknown_point', where)
        if (outcome === 'duplicate') {
          stats.duplicates++
          return 'duplicate'
        }
        break
      }
      case 'tel':
        if (applyTelemetry(ds, event as CloudEvent<Telemetry>, receivedWallMs, parsed.pointId) === 'unknown_point') return rejected('unknown_point', where)
        break
      case 'cmd_res':
        signalOf(parsed.pointId)
        if (!options.onCommandResponse) {
          stats.ignored++
          return 'ignored'
        }
        options.onCommandResponse(parsed.pointId, parsed.command, event.data as CommandResponse)
        break
      case 'cfg_ack':
        signalOf(parsed.pointId)
        if (!options.onCfgAck) {
          stats.ignored++
          return 'ignored'
        }
        options.onCfgAck(ds, parsed.pointId, event.data as CfgAck)
        break
      case 'update':
        signalOf(parsed.pointId)
        if (!options.onUpdate) {
          stats.ignored++
          return 'ignored'
        }
        options.onUpdate(ds, parsed.pointId, event.data as UpdateStatus)
        break
      default:
        stats.ignored++
        return 'ignored'
    }
    stats.accepted++
    return 'accepted'
  }

  return {
    handle,
    flushLogs: () => throttled.flush(),
    resetDedup: () => {
      seen = new SeenSet()
      sequence = new SequenceGapDetector()
    },
    lastEvent: () => last,
  }
}
