/** Starts the simulated edge device: reads the TLS material, opens the MQTT link and the evidence uploader. */
import { edgeSource, buildTopic, makeWillEvent, publicKeyFromPem } from '@gchub/edge-contract'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DeliveryTracker } from '../faults/reconciliation.ts'
import type { SimContext } from '../runtime/context.ts'
import { EdgeAgent } from './agent.ts'
import type { EdgeChaos } from './chaos.ts'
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
import { Snapshots } from './snapshots.ts'
import { EvidenceUploader } from './uploader.ts'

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
}

/** ONVIF mode: one link per camera of the registry (configured, or the scenario cameras on the local devices). */
function onvifCameras(ctx: SimContext): OnvifCameras {
  const edge = ctx.config.edge
  const onvif = ctx.config.onvif
  if (edge === undefined || onvif === undefined || onvif.username === null || onvif.password === null) {
    throw new Error('ONVIF credentials are missing')
  }
  const host = onvif.host === '0.0.0.0' || onvif.host === '::' ? '127.0.0.1' : onvif.host
  const cameras = edge.cameras ?? defaultCameraRegistry(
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
  const snapshots = cameras !== undefined && credential !== null && edge.cloudUrl !== null && edge.uploadToken !== null
    ? new Snapshots({
      pointId: edge.point,
      dir: join(ctx.config.dataDir, 'edge', 'snapshots'),
      cameraCredential: credential,
      streamBase,
      cameras,
      spawner,
      ffmpegPath: ctx.config.ffmpegPath,
      cloudUrl: edge.cloudUrl,
      token: edge.uploadToken,
      clock,
      log: ctx.log,
    })
    : undefined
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
  })
  agent.start()
  ctx.log.info('edge started', {
    point: edge.point,
    source: edgeSource(edge.point),
    uploads: uploader !== null,
    cameraMode: cameras === undefined ? 'world' : 'onvif',
    liveVideo: live !== undefined,
    snapshots: snapshots !== undefined,
  })
  return { agent, close: options => agent.stop(options) }
}
