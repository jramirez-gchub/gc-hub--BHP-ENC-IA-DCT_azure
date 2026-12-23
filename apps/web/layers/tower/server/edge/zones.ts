// Delivery of the zone configuration to an edge (live ingestion, Fase 6, P9-4).
// Publishing a version sends the retained `cfg/zones` of the point. The version stays `pending_delivery` until the
// `cfg/ack` of the edge for that version arrives with `applied`. A point without link gets the retained message
// when it connects again. If the app has no broker connection, the version is sent again after the next connect.
import type { CfgAck, CloudEvent, ZonesConfig } from '@gchub/edge-contract'
import { buildTopic, CLOUD_SOURCE, cfgZonesEventSchema, makeEvent, MESSAGE_TYPES } from '@gchub/edge-contract'
import type { TowerStore } from '../store/store'
import { pointZoneState, publishedZones } from '../utils/tower-config'
import { applyMachineChange } from '../utils/tower-data'
import { edgeCloud } from './cloud'
import { edgeLog } from './live'

let seq = 0

/** The `cfg/zones` event of the published version of a point. Validated with the contract. */
export function zonesConfigEvent(ds: TowerStore, pointId: string): CloudEvent<ZonesConfig> | null {
  const version = pointZoneState(ds, pointId).versions[0]
  if (!version) return null
  const event = makeEvent<ZonesConfig>({
    type: MESSAGE_TYPES.cfgZones,
    source: CLOUD_SOURCE,
    seq: ++seq,
    data: {
      version: version.version,
      pointId,
      publishedAt: version.publishedAt ?? new Date().toISOString(),
      zones: publishedZones(ds, pointId).map(z => ({ id: z.id, kind: z.kind, name: z.name, polygon: z.polygon })),
    },
  })
  const check = cfgZonesEventSchema.safeParse(event)
  if (!check.success) {
    edgeLog('edge_zones_invalid', { pointId, version: version.version })
    return null
  }
  return event
}

/** Publishes the retained zones of a point. False when the broker is not reachable now (it stays pending). */
export async function deliverZones(ds: TowerStore, pointId: string): Promise<boolean> {
  const cloud = edgeCloud()
  const event = zonesConfigEvent(ds, pointId)
  if (!cloud || !event) return false
  try {
    await cloud.publish(buildTopic(pointId, 'cfg_zones'), JSON.stringify(event), { qos: 1, retain: true })
    edgeLog('edge_zones_sent', { pointId, version: event.data.version })
    return true
  }
  catch {
    edgeLog('edge_zones_not_sent', { pointId, version: event.data.version })
    return false
  }
}

/** After a (re)connect of the app: send again every version that the edge has not confirmed. */
export async function redeliverPendingZones(ds: TowerStore): Promise<void> {
  for (const [pointId, presence] of ds.presence) {
    if (!presence.live) continue
    if (pointZoneState(ds, pointId).delivery === 'pending_delivery') await deliverZones(ds, pointId)
  }
}

/** `cfg/ack` of an edge. `applied` for the published version marks it `delivered`. */
export function applyCfgAck(ds: TowerStore, pointId: string, ack: CfgAck): 'delivered' | 'ignored' {
  if (ack.kind !== 'zones') return 'ignored'
  // Reading never stores the zones of a point: a point without a publication reads its first version from the inventory.
  const state = pointZoneState(ds, pointId)
  const versions = state.versions
  const current = versions[0]
  if (ack.status !== 'applied') {
    edgeLog('edge_zones_refused', { pointId, version: ack.version, status: ack.status })
    return 'ignored'
  }
  const entry = versions.find(v => v.version === ack.version)
  const isCurrent = current !== undefined && current.version === ack.version
  // A change of the user state inside an edge message: applied now and committed with the message (journal).
  if (entry && state.stored) applyMachineChange(ds, { kind: 'zone.delivery', pointId, version: ack.version, versionStatus: 'delivered', delivery: isCurrent ? 'delivered' : null })
  if (!isCurrent) return 'ignored'
  edgeLog('edge_zones_delivered', { pointId, version: ack.version })
  return 'delivered'
}
