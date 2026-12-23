// Delivery of the edge releases (edge update, ADR 0028) and the progress that the edges report.
// Publishing a release sends the retained `cfg/release` of the point, signed with the release key (detached JWS in the
// MQTT user property `jws`, like the commands). The edge verifies the signature and refuses a sequence that is not
// higher than its last one. A point without link gets the retained message when it connects again. If the app has no
// broker connection, the newest release that the edge has not reported is sent again after the next connect.
import type { CloudEvent, ReleaseConfig, UpdateStatus } from '@gchub/edge-contract'
import { buildTopic, CLOUD_SOURCE, cfgReleaseEventSchema, FINAL_UPDATE_PHASES, JWS_USER_PROPERTY, makeEvent, MESSAGE_TYPES } from '@gchub/edge-contract'
import type { EdgeRelease, ReleaseStatus } from '../../shared/tower-releases'
import { FINAL_RELEASE_STATUSES } from '../../shared/tower-releases'
import type { TowerStore } from '../store/store'
import { applyMachineChange } from '../utils/tower-data'
import { latestRelease, pointReleases } from '../utils/tower-releases'
import { edgeCloud } from './cloud'
import { edgeLog } from './live'

let seq = 0

/**
 * The signed `cfg/release` event of a release. `sign` gives the detached JWS of the release key (`signRelease` of the
 * contract). Null (and a log line) when the event fails the contract schema.
 */
export function releaseEvent(release: EdgeRelease, sign: (event: unknown) => string): { event: CloudEvent<ReleaseConfig>, jws: string } | null {
  const event = makeEvent<ReleaseConfig>({
    type: MESSAGE_TYPES.cfgRelease,
    source: CLOUD_SOURCE,
    seq: ++seq,
    data: {
      releaseId: release.releaseId,
      pointId: release.pointId,
      sequence: release.sequence,
      publishedAt: release.publishedAt,
      software: { version: release.softwareVersion, artifact: { ...release.artifacts.software } },
      model: { version: release.modelVersion, artifact: { ...release.artifacts.model } },
      conditions: { minBatteryPct: release.minBatteryPct, notBefore: null },
    },
  })
  if (!cfgReleaseEventSchema.safeParse(event).success) {
    edgeLog('edge_release_invalid', { pointId: release.pointId, sequence: release.sequence })
    return null
  }
  // The signature covers the exact object that is published.
  return { event, jws: sign(event) }
}

/**
 * Publishes the retained, signed `cfg/release` of the NEWEST release of a point. False when there is no release, no
 * broker link or no release key (the release stays `pending_delivery`).
 */
export async function deliverRelease(_ds: TowerStore, pointId: string): Promise<boolean> {
  const cloud = edgeCloud()
  const release = latestRelease(pointId)
  if (!cloud || !release) return false
  if (!cloud.signRelease) {
    edgeLog('edge_release_not_sent', { pointId, sequence: release.sequence, reason: 'no_signing_key' })
    return false
  }
  const signed = releaseEvent(release, cloud.signRelease)
  if (!signed) return false
  try {
    await cloud.publish(buildTopic(pointId, 'cfg_release'), JSON.stringify(signed.event), { qos: 1, retain: true, userProperties: { [JWS_USER_PROPERTY]: signed.jws } })
    edgeLog('edge_release_sent', { pointId, releaseId: release.releaseId, sequence: release.sequence })
    return true
  }
  catch {
    edgeLog('edge_release_not_sent', { pointId, sequence: release.sequence, reason: 'publish_failed' })
    return false
  }
}

/**
 * After a (re)connect of the app: send again the newest release of every point that the edge has not reported yet.
 * The message is retained: an edge without link gets it when it connects.
 */
export async function redeliverPendingReleases(ds: TowerStore): Promise<void> {
  for (const point of ds.points) {
    if (latestRelease(point.id)?.status === 'pending_delivery') await deliverRelease(ds, point.id)
  }
}

const FINAL_PHASES: readonly string[] = FINAL_UPDATE_PHASES

/** Status of a release after a phase: a final phase gives its own status, every other phase is "in progress". */
export function statusOfPhase(phase: UpdateStatus['phase']): ReleaseStatus {
  return FINAL_PHASES.includes(phase) ? phase as ReleaseStatus : 'in_progress'
}

export type UpdateOutcome = 'applied' | 'unknown_release' | 'sequence_mismatch' | 'already_final'

/**
 * `evt/update` of an edge: the progress of one of its releases. An unknown release (of another point too), a sequence
 * that differs from the release, or a release that already ended is ignored with a log line. Otherwise the progress is
 * a machine change inside the edge message: applied now and committed with the message (journal).
 */
export function applyUpdateEvent(ds: TowerStore, pointId: string, update: UpdateStatus): UpdateOutcome {
  const release = pointReleases(pointId).find(r => r.releaseId === update.releaseId)
  if (!release) {
    edgeLog('edge_update_ignored', { pointId, reason: 'unknown_release' })
    return 'unknown_release'
  }
  if (release.sequence !== update.sequence) {
    edgeLog('edge_update_ignored', { pointId, releaseId: release.releaseId, reason: 'sequence_mismatch' })
    return 'sequence_mismatch'
  }
  if (FINAL_RELEASE_STATUSES.includes(release.status)) {
    edgeLog('edge_update_ignored', { pointId, releaseId: release.releaseId, reason: 'already_final' })
    return 'already_final'
  }
  const status = statusOfPhase(update.phase)
  applyMachineChange(ds, { kind: 'release.progress', releaseId: release.releaseId, pointId, status, phase: update.phase, progressPct: update.progressPct, errorCode: update.errorCode, at: new Date(update.at).toISOString() })
  edgeLog('edge_update_progress', { pointId, releaseId: release.releaseId, sequence: release.sequence, phase: update.phase, ...(update.errorCode ? { errorCode: update.errorCode } : {}) })
  return 'applied'
}
