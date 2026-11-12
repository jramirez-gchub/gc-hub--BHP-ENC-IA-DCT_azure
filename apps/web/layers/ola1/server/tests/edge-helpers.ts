// Test helpers of the sim mode: configuration, a fake broker and I2 messages built with the contract.
// Only *.spec.ts files import this module. It never reaches a build (tests folder).
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTopic, edgeSource, makeEvent, MESSAGE_TYPES } from '@gchub/edge-contract'
import type { CloudEvent, TopicKind } from '@gchub/edge-contract'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { BrokerConnector, BrokerHandlers } from '../edge/mqtt'
import type { EdgeIngestion } from '../edge/runtime'
import { startEdgeIngestion } from '../edge/runtime'
import { ola1Dataset } from '../utils/ola1-mock'

/** Test value only. Not a secret of any environment. */
export const TEST_UPLOAD_TOKEN = 'test-upload-token-0123456789abcdef-not-a-secret'

/** Turns the sim mode on. Call it before the first `ola1Dataset()` of the spec file. */
export async function enableSimMode(): Promise<string> {
  const evidenceDir = await mkdtemp(join(tmpdir(), 'ola1-edge-'))
  Object.assign(testRuntimeConfig.ola1.edge, {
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

export interface FakeBroker {
  connector: BrokerConnector
  handlers: () => BrokerHandlers
  closed: () => boolean
}

export function fakeBroker(): FakeBroker {
  let handlers: BrokerHandlers | undefined
  let closed = false
  return {
    connector: (_settings, h) => {
      handlers = h
      return { close: async () => { closed = true } }
    },
    handlers: () => {
      if (!handlers) throw new Error('The ingestion did not connect')
      return handlers
    },
    closed: () => closed,
  }
}

export async function startTestIngestion(broker: FakeBroker, now?: () => number): Promise<EdgeIngestion> {
  const ingestion = await startEdgeIngestion({
    config: {
      enabled: true,
      allowInProduction: false,
      mqttUrl: testRuntimeConfig.ola1.edge.mqttUrl,
      caFile: 'ca',
      certFile: 'cert',
      keyFile: 'key',
      cmdSigningKeyFile: '',
      evidenceDir: testRuntimeConfig.ola1.edge.evidenceDir,
      uploadToken: TEST_UPLOAD_TOKEN,
      heartbeatSeconds: 30,
    },
    connector: broker.connector,
    dataset: ola1Dataset,
    readPem: async () => Buffer.from('test pem'),
    now,
  })
  if (!ingestion) throw new Error('The ingestion did not start')
  return ingestion
}

let seq = 0
const TYPES: Partial<Record<TopicKind, string>> = {
  state: MESSAGE_TYPES.state,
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

/** Publishes an event on the topic of its kind and waits until the ingestion applied it. */
export async function deliver(ingestion: EdgeIngestion, broker: FakeBroker, kind: TopicKind, payload: unknown, pointId = 'P-01'): Promise<void> {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  broker.handlers().onMessage(buildTopic(pointId, kind), Buffer.from(body))
  await ingestion.idle()
}

export const iso = (ms: number) => new Date(ms).toISOString()

export interface FindingInit {
  findingId?: string
  capturedAt?: string
  zoneId?: string | null
  status?: 'open' | 'closed'
  closedAt?: string | null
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
  }
}

export function stateData(cameras: { cameraId: string, online: boolean }[] = [
  { cameraId: 'P-01-PTZ-1', online: true },
  { cameraId: 'P-01-PTZ-2', online: true },
  { cameraId: 'P-01-PTZ-3', online: true },
  { cameraId: 'P-01-TOP', online: true },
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
