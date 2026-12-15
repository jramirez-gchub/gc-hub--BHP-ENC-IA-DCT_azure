// Test helpers of the live ingestion: configuration, a fake broker and I2 messages built with the contract.
// Only *.spec.ts files import this module. It never reaches a build (tests folder).
import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTopic, edgeSource, makeEvent, MESSAGE_TYPES, TOPIC_SPECS } from '@gchub/edge-contract'
import type { CloudEvent, TopicKind } from '@gchub/edge-contract'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { RelayFetch } from '../edge/cloud'
import type { IPublishPacket } from 'mqtt'
import type { AckClient, BrokerConnector, BrokerHandlers, PublishOptions } from '../edge/mqtt'
import { acknowledgeAfterIngest } from '../edge/mqtt'
import type { EdgeIngestion, EdgeIngestionOptions } from '../edge/runtime'
import { startEdgeIngestion } from '../edge/runtime'
import { towerStore } from '../store/store'

/** Test value only. Not a secret of any environment. */
export const TEST_UPLOAD_TOKEN = 'test-upload-token-0123456789abcdef-not-a-secret'

/** Turns the live ingestion on. Call it in `beforeAll`, before the first request. */
export async function enableSimMode(): Promise<string> {
  const evidenceDir = await mkdtemp(join(tmpdir(), 'tower-edge-'))
  Object.assign(testRuntimeConfig.tower.edge, {
    enabled: true,
    mqttUrl: 'mqtts://mqtt.test.invalid:8883',
    caFile: '/pki/test/ca.crt',
    certFile: '/pki/test/client.crt',
    keyFile: '/pki/test/client.key',
    evidenceDir,
    uploadToken: TEST_UPLOAD_TOKEN,
    heartbeatSeconds: 30,
  })
  return evidenceDir
}

export interface PublishedMessage { topic: string, payload: string, options: PublishOptions }

/** A `callback` of `handleMessage` that the client called: a PUBACK for QoS 1, the next packet for QoS 0. */
export interface FakeAck { messageId: number, qos: 0 | 1, arrivedLink: number, ackLink: number }

export interface FakeBroker {
  connector: BrokerConnector
  handlers: () => BrokerHandlers
  /** True when the ingestion closed its newest connection. */
  closed: () => boolean
  /** Connections that the ingestion opened (1 after the start, 1 more after each recovery). */
  connections: () => number
  /**
   * The broker sends a PUBLISH as MQTT.js receives it: the client emits `message`, then calls `handleMessage`, whose
   * override (`acknowledgeAfterIngest` of edge/mqtt.ts, the real one) decides when its callback runs. Gives the id.
   */
  send: (topic: string, payload: string | Buffer, qos?: 0 | 1) => number
  /** Every callback of `handleMessage`, in call order. */
  acks: FakeAck[]
  /** The link drops and the same client connects again (keepalive timeout and reconnect of MQTT.js). */
  dropLink: () => void
  /** Messages the app published (commands, desired configuration). */
  published: PublishedMessage[]
  /** False: `publish` rejects and `connected()` is false (broker link down). */
  online: boolean
  /** Called for every publish, after it is recorded (a fake edge answers here). */
  onPublish?: (message: PublishedMessage) => void
}

type FakeClient = AckClient & EventEmitter

function fakeClient(): FakeClient {
  const client = new EventEmitter() as FakeClient
  client.connected = true
  client.handleMessage = (_packet, callback) => callback()
  return client
}

export function fakeBroker(): FakeBroker {
  let handlers: BrokerHandlers | undefined
  let client: FakeClient | undefined
  let closed = false
  let connections = 0
  // Number of the link of now: a new one at each connection and at each drop.
  let link = 0
  let messageId = 0
  const broker: FakeBroker = {
    published: [],
    online: true,
    acks: [],
    connector: (_settings, h) => {
      handlers = h
      const own = fakeClient()
      acknowledgeAfterIngest(own, h.onMessage)
      client = own
      closed = false
      connections++
      link++
      return {
        connected: () => broker.online && own.connected,
        publish: async (topic, payload, options) => {
          if (!broker.online) throw new Error('not_connected')
          const message = { topic, payload, options }
          broker.published.push(message)
          queueMicrotask(() => broker.onPublish?.(message))
        },
        close: async () => {
          if (client === own) closed = true
          if (!own.connected) return
          own.connected = false
          own.emit('close')
        },
      }
    },
    handlers: () => {
      if (!handlers) throw new Error('The ingestion did not connect')
      return handlers
    },
    closed: () => closed,
    connections: () => connections,
    send: (topic, payload, qos = 1) => {
      if (!client) throw new Error('The ingestion did not connect')
      const id = ++messageId
      const body = typeof payload === 'string' ? Buffer.from(payload) : payload
      const packet: IPublishPacket = { cmd: 'publish', topic, payload: body, qos, messageId: id, dup: false, retain: false }
      const arrivedLink = link
      client.emit('message', topic, body, packet)
      client.handleMessage(packet, () => {
        broker.acks.push({ messageId: id, qos, arrivedLink, ackLink: link })
      })
      return id
    },
    dropLink: () => {
      if (!client) throw new Error('The ingestion did not connect')
      client.connected = false
      client.emit('close')
      link++
      client.connected = true
    },
  }
  return broker
}

export interface TestIngestionOptions extends Pick<EdgeIngestionOptions, 'reloadFromDatabase' | 'probeDatabase' | 'sleep'> {
  now?: () => number
  /** PEM of the command signing key. Without it, commands answer 503. */
  signingKeyPem?: string
  /** PEM of the release signing key (ADR 0028). Without it, no release is sent. */
  releaseKeyPem?: string
  relayFetch?: RelayFetch
}

export async function startTestIngestion(broker: FakeBroker, nowOrOptions?: (() => number) | TestIngestionOptions): Promise<EdgeIngestion> {
  const options: TestIngestionOptions = typeof nowOrOptions === 'function' ? { now: nowOrOptions } : nowOrOptions ?? {}
  const { now } = options
  const ingestion = await startEdgeIngestion({
    config: {
      enabled: true,
      mqttUrl: testRuntimeConfig.tower.edge.mqttUrl,
      caFile: 'ca',
      certFile: 'cert',
      keyFile: 'key',
      cmdSigningKeyFile: options.signingKeyPem ? 'cmd-signing.key' : '',
      releaseSigningKeyFile: options.releaseKeyPem ? 'release-signing.key' : '',
      releaseDir: testRuntimeConfig.tower.releaseDir,
      evidenceDir: testRuntimeConfig.tower.edge.evidenceDir,
      evidenceQuotaBytes: testRuntimeConfig.tower.edge.evidenceQuotaBytes,
      evidenceFetchedBytes: testRuntimeConfig.tower.edge.evidenceFetchedBytes,
      uploadToken: TEST_UPLOAD_TOKEN,
      heartbeatSeconds: 30,
      relayWhepUrl: testRuntimeConfig.tower.edge.relayWhepUrl,
      relayHookSecret: testRuntimeConfig.tower.edge.relayHookSecret,
      liveSessionSeconds: testRuntimeConfig.tower.edge.liveSessionSeconds,
      snapshotSeconds: 30,
    },
    connector: broker.connector,
    dataset: async () => towerStore(),
    readPem: async path => Buffer.from(path === 'cmd-signing.key' && options.signingKeyPem ? options.signingKeyPem : path === 'release-signing.key' && options.releaseKeyPem ? options.releaseKeyPem : 'test pem'),
    now,
    relayFetch: options.relayFetch,
    timers: false,
    reloadFromDatabase: options.reloadFromDatabase,
    probeDatabase: options.probeDatabase,
    sleep: options.sleep,
  })
  if (!ingestion) throw new Error('The ingestion did not start')
  return ingestion
}

let seq = 0
const TYPES: Partial<Record<TopicKind, string>> = {
  state: MESSAGE_TYPES.state,
  inventory: MESSAGE_TYPES.inventory,
  obs: MESSAGE_TYPES.observations,
  finding: MESSAGE_TYPES.finding,
  evidence: MESSAGE_TYPES.evidence,
  health: MESSAGE_TYPES.health,
  tel: MESSAGE_TYPES.telemetry,
}

/** An edge event of P-01 (or `pointId`) with the next sequence number. */
export function edgeEvent<T>(kind: TopicKind, data: T, init: { pointId?: string, seq?: number, time?: string, sentAt?: string, source?: string } = {}): CloudEvent<T> {
  const pointId = init.pointId ?? 'P-01'
  return makeEvent({ type: TYPES[kind] ?? '', source: init.source ?? edgeSource(pointId), data, seq: init.seq ?? ++seq, time: init.time, sentAt: init.sentAt })
}

/** Publishes an event on the topic of its kind (with its QoS, through the ack gate) and waits until the ingestion applied it. */
export async function deliver(ingestion: EdgeIngestion, broker: FakeBroker, kind: TopicKind, payload: unknown, pointId = 'P-01'): Promise<void> {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  broker.send(buildTopic(pointId, kind), Buffer.from(body), TOPIC_SPECS[kind].qos === 0 ? 0 : 1)
  await ingestion.idle()
}

export const iso = (ms: number) => new Date(ms).toISOString()

export interface FindingInit {
  findingId?: string
  capturedAt?: string
  zoneId?: string | null
  status?: 'open' | 'closed'
  closedAt?: string | null
  /** The path of the person during the episode, in pixels of the frame (ADR 0034). */
  path?: { at: string, x: number, y: number }[]
  eventTypeId?: string
  severity?: string
  thumbnail?: { sha256: string, bytes: number } | null
  clip?: { sha256: string, bytes: number, durationMs: number } | null
  cameraId?: string
  pointId?: string
}

/** A valid `finding` payload (data of the event). */
export function findingData(init: FindingInit = {}) {
  return {
    findingId: init.findingId ?? crypto.randomUUID(),
    eventTypeId: init.eventTypeId ?? 'no_helmet',
    severity: init.severity ?? 'critical',
    pointId: init.pointId ?? 'P-01',
    cameraId: init.cameraId ?? 'P-01-PTZ-1',
    zoneId: init.zoneId === undefined ? 'Z-P01-ACC' : init.zoneId,
    capturedAt: init.capturedAt ?? iso(Date.now() - 5000),
    confidence: 0.91,
    condition: 'dust',
    frame: { width: 1280, height: 720 },
    boxes: [{ kind: 'person', bbox: [100, 200, 80, 160] }],
    anonymized: true,
    anonymizedAt: 'edge',
    evidence: {
      thumbnail: init.thumbnail === undefined ? { sha256: 'a'.repeat(64), bytes: 1000 } : init.thumbnail,
      clip: init.clip === undefined ? null : init.clip,
    },
    status: init.status ?? 'open',
    closedAt: init.closedAt ?? null,
    ...(init.path ? { path: init.path } : {}),
  }
}

export function stateData(cameras: { cameraId: string, online: boolean }[] = [
  { cameraId: 'P-01-PAN-1', online: true },
  { cameraId: 'P-01-PAN-2', online: true },
  { cameraId: 'P-01-PTZ-1', online: true },
  { cameraId: 'P-01-PTZ-2', online: true },
  { cameraId: 'P-01-PTZ-3', online: true },
]) {
  return {
    online: true,
    softwareVersion: '0.1.0',
    modelVersion: 'sim-epp-0.1',
    rulesVersion: 'sim-r-1',
    zonesVersion: 1,
    bootId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c',
    uptimeSec: 60,
    cameras,
    queuedEvents: 0,
  }
}

/** A valid `inventory` of a point that the seed does not have (P-11), with one camera and one monitoring zone. */
export function inventoryData(pointId = 'P-11', init: { activatedAt?: string | null, zonesVersion?: number } = {}) {
  const n = pointId.slice(2)
  const activatedAt = init.activatedAt === undefined ? iso(Date.now() - 86_400_000) : init.activatedAt
  return {
    pointId,
    name: `Punto de prueba ${n}`,
    front: 'Frente de prueba',
    activation: activatedAt ? 'operating' : 'not_activated',
    activatedAt,
    location: { lat: -24.3, lon: -69.1 },
    softwareVersion: 'sim-edge/0.2.0',
    modelVersion: 'epp-v1.3',
    rulesVersion: 'r-07',
    cameras: activatedAt
      ? [
          { cameraId: `${pointId}-PAN-1`, code: 'PAN-1', role: 'panoramic', label: 'Panorámica 180° 1', position: { x: 0, y: 0, heightM: 9 }, panDeg: 0, tiltDeg: -10, hfovDeg: 180, rangeM: 120 },
          { cameraId: `${pointId}-PTZ-1`, code: 'PTZ-1', role: 'ptz', label: 'PTZ-1 · IA', position: { x: 0, y: 0, heightM: 6 }, panDeg: 0, tiltDeg: -6, hfovDeg: 60, rangeM: 60, ptz: { panRange: { min: -170, max: 170 }, tiltRange: { min: -70, max: 10 }, zoomRange: { min: 1, max: 16 }, presets: [{ id: 1, name: 'Vigilancia' }], homePreset: 1 } },
        ]
      : [],
    zonesVersion: activatedAt ? (init.zonesVersion ?? 1) : 0,
    zones: activatedAt
      ? [{ zoneId: `Z-P${n}-MON`, kind: 'monitoring', name: 'Z-Monitoreo de prueba', polygon: [[0, 0], [20, 0], [20, 20], [0, 20]], cameraIds: [`${pointId}-PAN-1`, `${pointId}-PTZ-1`], activeEventTypeIds: ['no_helmet', 'no_vest'] }]
      : [],
  }
}

/** A valid `observations` period (5 min) of a zone. */
export function observationsData(init: { pointId?: string, zoneId?: string, startMs?: number, observations?: number, compliant?: number, occupancy?: { cameraId: string, cols: number, rows: number, frame: { width: number, height: number }, cells: number[] } } = {}) {
  const start = init.startMs ?? Math.floor((Date.now() - 600_000) / 300_000) * 300_000
  const observations = init.observations ?? 10
  const compliant = init.compliant ?? 8
  return {
    pointId: init.pointId ?? 'P-01',
    zoneId: init.zoneId ?? 'Z-P01-ACC',
    periodStart: iso(start),
    periodEnd: iso(start + 300_000),
    condition: 'normal',
    observations,
    compliant,
    noHelmet: observations - compliant,
    noVest: 0,
    dataGap: false,
    ...(init.occupancy ? { occupancy: init.occupancy } : {}),
  }
}
