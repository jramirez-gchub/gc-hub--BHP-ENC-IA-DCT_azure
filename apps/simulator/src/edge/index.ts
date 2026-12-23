/**
 * Starts the simulated edge device: reads the TLS material, opens the MQTT link, the evidence uploader and the
 * update component (release key `release-signing.pub`, artifact downloader).
 */
import { edgeSource, buildTopic, makeWillEvent, pointIdOfCamera, publicKeyFromPem } from '@gchub/edge-contract'
import { readFileSync } from 'node:fs'
import type { KeyObject } from 'node:crypto'
import { join } from 'node:path'
import type { DeliveryTracker } from '../faults/reconciliation.ts'
import type { SimContext } from '../runtime/context.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { RenderTarget } from '../render/target.ts'
import { EdgeAgent } from './agent.ts'
import type { EdgeChaos } from './chaos.ts'
import type { EvidenceFetcher } from './evidence-fetch.ts'
import { createMqttLink } from './link.ts'
import type { MqttLink } from './link.ts'
import { LiveSessions } from './live.ts'
import { toContractCameraId } from './mapping.ts'
import { OnvifCameras } from './onvif/gateway.ts'
import type { CameraGateway } from './onvif/gateway.ts'
import { defaultCameraRegistry } from './onvif/registry.ts'
import { spawnChild } from './process.ts'
import type { ProcessSpawner } from './process.ts'
import { UnskewedReplayGuard } from './replay.ts'
import { SNAPSHOT_HEIGHT, SNAPSHOT_WIDTH, Snapshots } from './snapshots.ts'
import type { GrabResult } from './snapshots.ts'
import type { Spawner } from '../evidence/spawner.ts'
import { ReleaseDownloader } from './release-downloader.ts'
import { EvidenceUploader } from './uploader.ts'
import type { UpdaterDeps } from './updater.ts'

export interface EdgeHandle {
  agent: EdgeAgent
  close(options?: { crash?: boolean }): Promise<void>
}

export interface StartEdgeDeps {
  /** Edge wall clock. Later phases pass a skewed one. */
  clock?: () => Date
  /** Replaces the real MQTT link (tests). */
  link?: MqttLink
  /** Replaces the ONVIF cameras (tests). */
  cameras?: CameraGateway
  /** Replaces the process spawner of live video and snapshots (tests). */
  spawner?: ProcessSpawner
  /** Fault switches (Fase 7). Its clock replaces the edge clock when `clock` is not given. */
  chaos?: EdgeChaos
  /** Reconciliation records. */
  delivery?: DeliveryTracker
  /** Folder of `ca.crt`, `client.crt` and `client.key` to use instead of the point identity (identity faults). */
  identityDir?: string
  /** Send again what the cloud has not acknowledged (restart). */
  resume?: boolean
  /** Evidence on demand of the point (Fase 10). It outlives the agent: the supervisor passes the same one. */
  evidence?: EvidenceFetcher
  /** Encoder of the rendered snapshots (tests). */
  snapshotEncoder?: Spawner
  /** Battery charge at the start (the last telemetry of the seed). */
  batteryStartPct?: number
  /** Restarts the edge so that another release runs (edge update). The supervisor passes it. */
  restart?: () => void
  /** Timing of the update component (tests). */
  updateTiming?: UpdaterDeps['timing']
}

/**
 * Frame of a contract camera for a snapshot: one render of the world camera at the snapshot size (the simulator stands
 * in for an RTSP grab). A camera whose feed is down gives no frame.
 */
export function worldFrameGrabber(ctx: SimContext, pointId: string): (cameraId: string) => GrabResult {
  const targets = new Map<string, RenderTarget>()
  const height = Math.max(2, Math.round((SNAPSHOT_WIDTH * ctx.config.height) / ctx.config.width / 2) * 2) || SNAPSHOT_HEIGHT
  return (cameraId) => {
    const world = ctx.simulation.world
    const camera = world.cameras.find(c => toContractCameraId(c.id, pointId) === cameraId)
    if (camera === undefined) return { kind: 'unknown' }
    if (ctx.feeds.mode(camera.id).kind === 'down') return { kind: 'offline' }
    let target = targets.get(camera.id)
    if (target === undefined) {
      target = createRenderTarget(SNAPSHOT_WIDTH, height)
      targets.set(camera.id, target)
    }
    renderCamera(world, camera.id, target, { osd: true })
    return { kind: 'frame', width: target.width, height: target.height, rgba: target.rgba }
  }
}

/** ONVIF mode: one link per camera of the registry (configured, or the scenario cameras on the local devices). */
function onvifCameras(ctx: SimContext): OnvifCameras {
  const edge = ctx.config.edge
  const onvif = ctx.config.onvif
  if (edge === undefined || onvif === undefined || onvif.username === null || onvif.password === null) {
    throw new Error('ONVIF credentials are missing')
  }
  const host = onvif.host === '0.0.0.0' || onvif.host === '::' ? '127.0.0.1' : onvif.host
  const configured = edge.cameras?.filter(c => pointIdOfCamera(c.cameraId) === edge.point) ?? []
  const cameras = configured.length > 0 ? configured : defaultCameraRegistry(
    ctx.simulation.scenario.cameras
      .map(c => ({ simId: c.id, cameraId: toContractCameraId(c.id, edge.point) }))
      .filter((c): c is { simId: string, cameraId: string } => c.cameraId !== null),
    `http://${host}:${onvif.port}`,
  )
  return new OnvifCameras({ cameras, username: onvif.username, password: onvif.password, log: ctx.log })
}

/** Needs `ctx.config.edge`. Does not wait for the broker: the link connects and reconnects by itself. */
export function startEdge(ctx: SimContext, deps: StartEdgeDeps = {}): EdgeHandle {
  const edge = ctx.config.edge
  if (edge === undefined) throw new Error('edge configuration is missing')
  const read = (name: string): Buffer => readFileSync(join(edge.tlsDir, name))
  const publicKey = publicKeyFromPem(read('cmd-signing.pub').toString('utf8'))
  // Edge update: a PKI of an older version has no release key. The edge then ignores every release.
  let releaseKey: KeyObject | null = null
  try {
    releaseKey = publicKeyFromPem(read('release-signing.pub').toString('utf8'))
  }
  catch {
    ctx.log.warn('release-signing.pub is missing or invalid: edge update is off', { point: edge.point })
  }
  const clock = deps.clock ?? deps.chaos?.now ?? (() => new Date())
  const identity = deps.identityDir ?? edge.tlsDir
  const readIdentity = (name: string): Buffer => readFileSync(join(identity, name))
  const host = new URL(edge.mqttUrl).hostname
  const link = deps.link ?? createMqttLink({
    url: edge.mqttUrl,
    clientId: edge.point,
    tls: { ca: readIdentity('ca.crt'), cert: readIdentity('client.crt'), key: readIdentity('client.key') },
    serverName: host,
    will: { topic: buildTopic(edge.point, 'state'), payload: JSON.stringify(makeWillEvent(edge.point)) },
    log: ctx.log,
  })
  const uploader = edge.cloudUrl !== null && edge.uploadToken !== null
    ? new EvidenceUploader({
      dir: join(ctx.config.dataDir, 'edge', 'uploads'),
      cloudUrl: edge.cloudUrl,
      token: edge.uploadToken,
      pointId: edge.point,
      log: ctx.log,
      ...(deps.delivery === undefined ? {} : { onResult: (job: { findingId: string, kind: 'thumbnail' | 'clip' }, outcome: 'uploaded' | 'rejected' | 'gave_up') => deps.delivery?.evidence(job.findingId, job.kind, outcome) }),
    })
    : null
  const cameras = deps.cameras ?? (edge.cameraMode === 'onvif' ? onvifCameras(ctx) : undefined)
  const spawner = deps.spawner ?? spawnChild
  const credential = edge.cameraCredential
  // The stream URIs of the cameras must point to the site media server (GetStreamUri of the devices).
  const streamBase = ctx.config.onvif?.rtspBase ?? 'rtsp://127.0.0.1:8554'
  // Live video and snapshots read the camera streams: ONVIF mode and the read credential are needed.
  const live = cameras !== undefined && credential !== null && edge.relayUrl !== null
    ? new LiveSessions({ pointId: edge.point, relayUrl: edge.relayUrl, cameraCredential: credential, streamBase, cameras, spawner, ffmpegPath: ctx.config.ffmpegPath, clock, log: ctx.log })
    : undefined
  // Snapshots are rendered from the world camera (one frame, one short JPEG encode): no RTSP stream per shot.
  const snapshots = edge.cloudUrl !== null && edge.uploadToken !== null
    ? new Snapshots({
      pointId: edge.point,
      dir: join(ctx.config.dataDir, 'edge', 'snapshots'),
      grab: worldFrameGrabber(ctx, edge.point),
      ...(deps.snapshotEncoder === undefined ? {} : { encoder: deps.snapshotEncoder }),
      ...(cameras === undefined ? {} : { cameras }),
      spawner,
      ffmpegPath: ctx.config.ffmpegPath,
      cloudUrl: edge.cloudUrl,
      token: edge.uploadToken,
      clock,
      log: ctx.log,
    })
    : undefined
  const downloader = edge.cloudUrl !== null && edge.uploadToken !== null
    ? new ReleaseDownloader({ cloudUrl: edge.cloudUrl, token: edge.uploadToken, pointId: edge.point, log: ctx.log })
    : null
  const evidence = deps.evidence
  // Runs as the `afterResponse` of `evidence.fetch`: only after the response that tells the cloud the hash and size.
  const upload = uploader === null
    ? null
    : (job: { findingId: string, kind: 'thumbnail' | 'clip', path: string, sha256: string, bytes: number }): void => {
        uploader.enqueue(job)
        void uploader.runDue()
      }
  const agent = new EdgeAgent({
    pointId: edge.point,
    link,
    simulation: ctx.simulation,
    findings: ctx.findings,
    dataDir: ctx.config.dataDir,
    publicKey,
    // Not the skewed clock: a clock_skew fault must not purge the memory of used command ids.
    replayGuard: new UnskewedReplayGuard(),
    clock,
    uploader,
    log: ctx.log,
    ...(cameras === undefined ? {} : { cameras }),
    ...(live === undefined ? {} : { live }),
    ...(snapshots === undefined ? {} : { snapshots }),
    ...(deps.chaos === undefined ? {} : { chaos: deps.chaos }),
    ...(deps.delivery === undefined ? {} : { delivery: deps.delivery }),
    ...(deps.resume === true ? { resume: true } : {}),
    ...(ctx.point === undefined ? {} : { point: ctx.point }),
    ...(evidence === undefined ? {} : { evidenceFetch: (request: Parameters<EvidenceFetcher['fetch']>[0]) => evidence.fetch(request, upload) }),
    ...(deps.batteryStartPct === undefined ? {} : { batteryStartPct: deps.batteryStartPct }),
    release: {
      publicKey: releaseKey,
      downloader,
      restart: deps.restart ?? null,
      ...(deps.updateTiming === undefined ? {} : { timing: deps.updateTiming }),
    },
  })
  agent.start()
  ctx.log.info('edge started', {
    point: edge.point,
    source: edgeSource(edge.point),
    uploads: uploader !== null,
    cameraMode: cameras === undefined ? 'world' : 'onvif',
    liveVideo: live !== undefined,
    snapshots: snapshots !== undefined,
    updates: releaseKey !== null && downloader !== null,
  })
  return { agent, close: options => agent.stop(options) }
}
