// Periodic snapshots of the live edges (Fase 6, DIF-02). Decision (ADR 0019): the cloud sends a signed `snapshot`
// command per online camera of each edge point with a link, every `snapshotSeconds` (30 s). The response of the
// edge is the manifest (SHA-256, size, capture time, `anonymized: true`). The edge then uploads the JPEG with
// PUT /api/edge/v1/snapshots/:requestId (bearer token). The app stores it only if size and hash match the response.
// Why the command and not a new event topic: no new topic or broker ACL, the same signature, expiry and audit of
// every command, and no message is queued while the link is down (Message Expiry 10 s): "only while the link is up".
import { CAMERA_ID } from '@gchub/edge-contract'
import { z } from 'zod'
import type { CommandIssuer } from './commands'
import type { EdgeCloud } from './cloud'
import { towerStore } from '../store/store'
import { edgeLog, onlineEdgePoints } from './live'

/** Contract limit of a thumbnail. */
export const MAX_SNAPSHOT_BYTES = 1_048_576
/** A response waits this long for its upload. */
const EXPECTATION_TTL_MS = 120_000
const MAX_EXPECTATIONS = 500
const SNAPSHOT_COMMAND_TIMEOUT_MS = 20_000
export const SNAPSHOT_ISSUER: CommandIssuer = { sub: 'system:snapshot', name: 'Snapshot periódico' }

const resultSchema = z.strictObject({
  thumbnail: z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().min(1).max(MAX_SNAPSHOT_BYTES) }),
  capturedAt: z.iso.datetime({ offset: true }),
  anonymized: z.literal(true),
})

export interface SnapshotExpectation {
  pointId: string
  cameraId: string
  sha256: string
  bytes: number
  capturedWallMs: number
  untilMs: number
}

const expected = new Map<string, SnapshotExpectation>()

function prune(nowMs: number): void {
  for (const [id, e] of expected) if (e.untilMs < nowMs) expected.delete(id)
}

/** The manifest of a snapshot upload, or undefined (unknown, expired or of another point). */
export function snapshotExpectation(requestId: string, pointId: string, nowMs = Date.now()): SnapshotExpectation | undefined {
  prune(nowMs)
  const e = expected.get(requestId)
  return e && e.pointId === pointId ? e : undefined
}

export function consumeSnapshotExpectation(requestId: string): void {
  expected.delete(requestId)
}

/** Gives back a consumed expectation (its upload was not committed): the retry of the edge finds it. Not after its expiry. */
export function restoreSnapshotExpectation(requestId: string, expectation: SnapshotExpectation, nowMs = Date.now()): void {
  prune(nowMs)
  if (expectation.untilMs < nowMs || expected.size >= MAX_EXPECTATIONS) return
  expected.set(requestId, expectation)
}

/** Sends the snapshot command of one camera and registers the manifest of the response. */
export async function requestSnapshot(cloud: EdgeCloud, pointId: string, cameraId: string, nowMs = Date.now()): Promise<boolean> {
  if (!CAMERA_ID.test(cameraId) || cameraId.slice(0, 4) !== pointId) return false
  const result = await cloud.commander.send(pointId, 'snapshot', { cameraId }, SNAPSHOT_ISSUER, null, SNAPSHOT_COMMAND_TIMEOUT_MS)
  if (!result.ok) return false
  const parsed = resultSchema.safeParse(result.result)
  if (!parsed.success) {
    edgeLog('edge_snapshot_invalid', { pointId, cameraId })
    return false
  }
  prune(nowMs)
  if (expected.size >= MAX_EXPECTATIONS) return false
  expected.set(result.requestId, {
    pointId,
    cameraId,
    sha256: parsed.data.thumbnail.sha256,
    bytes: parsed.data.thumbnail.bytes,
    // The edge clock is not trusted beyond the receive time.
    capturedWallMs: Math.min(Date.parse(parsed.data.capturedAt), Date.now()),
    untilMs: nowMs + EXPECTATION_TTL_MS,
  })
  return true
}

/** One round: a command for each online camera of each point with a link. One command per camera at a time. */
export function createSnapshotScheduler(cloud: EdgeCloud) {
  const inFlight = new Set<string>()
  return {
    async tick(): Promise<void> {
      if (!cloud.connected()) return
      const jobs: Promise<unknown>[] = []
      for (const point of onlineEdgePoints(towerStore())) {
        for (const cameraId of point.cameras) {
          if (inFlight.has(cameraId)) continue
          inFlight.add(cameraId)
          jobs.push(requestSnapshot(cloud, point.pointId, cameraId).finally(() => inFlight.delete(cameraId)))
        }
      }
      await Promise.all(jobs)
    },
  }
}

/** Tests: forget every expectation. */
export function clearSnapshotExpectations(): void {
  expected.clear()
}
