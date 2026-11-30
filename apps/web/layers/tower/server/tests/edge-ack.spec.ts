// PUBACK after the commit and the failure policy of the ingestion (ADR 0025 section 3, point 4, and section 4).
// The fake broker drives the real `acknowledgeAfterIngest` of edge/mqtt.ts like MQTT.js does (`message`, then
// `handleMessage`). The persistence is a test double; the waits (retries, probe backoff) are a manual clock.
import { rm } from 'node:fs/promises'
import { buildTopic } from '@gchub/edge-contract'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { dbFault } from '~~/server/database/health'
import { ingestStats } from '../edge/live'
import { MAX_PENDING_QOS0 } from '../edge/mqtt'
import { classifyCommitFailure } from '../persistence/commit-failure'
import { TowerPersistenceDataError } from '../persistence/sql/rows'
import { TowerWriteConflictError } from '../persistence/sql/writers'
import type { EdgeIngestion } from '../edge/runtime'
import { enqueueIngest, ingestIdle, IngestStepDroppedError, ingestStopped, IngestStoppedError, MAX_STOPS_PER_MESSAGE, persistThenApply, resetIngestPolicy } from '../persistence/journal'
import type { TowerChange, TowerPersistence } from '../persistence/port'
import { CommitTimeoutError, setTowerPersistence } from '../persistence/port'
import { applySeedBundle } from '../store/seed'
import type { TowerStore } from '../store/store'
import { towerStore, TowerStore as Store, replaceTowerStore } from '../store/store'
import { commitChanges, towerState } from '../utils/tower-data'
import type { FakeBroker } from './edge-helpers'
import { edgeEvent, enableSimMode, fakeBroker, findingData, startTestIngestion } from './edge-helpers'
import { USERS } from './handlers.cases'
import { frozenBundle, resetTowerState, resetTowerStore } from './state'

const FINDING_TOPIC = buildTopic('P-01', 'finding')
const TEL_TOPIC = buildTopic('P-01', 'tel')

/** A persistence that fails while `fail` is true (with `failWith`, or a plain error) and holds the commits while `hold` is true. */
interface TestPersistence extends TowerPersistence {
  fail: boolean
  failWith: unknown
  hold: boolean
  calls: number
  commits: TowerChange[][]
  release: () => void
}

function testPersistence(): TestPersistence {
  const held: (() => void)[] = []
  const p: TestPersistence = {
    fail: false,
    failWith: null,
    hold: false,
    calls: 0,
    commits: [],
    commit: async (changes) => {
      p.calls++
      if (p.hold) await new Promise<void>(resolve => held.push(resolve))
      if (p.fail) throw p.failWith ?? new Error('Login failed for user gchub_app (10.0.0.6:1433)')
      p.commits.push([...changes])
    },
    release: () => {
      for (const resolve of held.splice(0)) resolve()
    },
  }
  return p
}

/** A tedious `RequestError` as it reaches the persistence: code `EREQUEST` and the SQL Server error number. */
const requestError = (number: number) => Object.assign(new Error(`SQL error ${number} on table of gchub_app`), { code: 'EREQUEST', number })
/** A duplicate key as Kysely rejects it: the array of the 2 error tokens of tedious (2627, then 3621 "terminated"). */
const duplicateKey = () => [requestError(2627), requestError(3621)]

/** Every wait of the ingestion waits here until the test lets it end. */
function manualClock() {
  const waits: { ms: number, resolve: () => void }[] = []
  const delays: number[] = []
  return {
    delays,
    sleep: (ms: number) => new Promise<void>((resolve) => {
      delays.push(ms)
      waits.push({ ms, resolve })
    }),
    /** Ends the oldest wait, as soon as there is one. Gives its length. */
    next: async (): Promise<number> => {
      await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0))
      const wait = waits.shift()!
      wait.resolve()
      return wait.ms
    },
    pending: () => waits.length,
  }
}

/** A new store with the frozen seed, without waiting for the chain: a reload runs inside a step of the chain. */
async function reloadedStore(): Promise<void> {
  const store = new Store()
  await applySeedBundle(store, await frozenBundle())
  store.drainChanges()
  replaceTowerStore(store)
}

let evidenceDir: string
let ds: TowerStore
let broker: FakeBroker
let ingestion: EdgeIngestion | undefined
let persistence: TestPersistence
let clock: ReturnType<typeof manualClock>
let probe: ReturnType<typeof vi.fn<() => Promise<void>>>
let reload: ReturnType<typeof vi.fn<() => Promise<void>>>
let order: string[]

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  evidenceDir = await enableSimMode()
})

afterAll(async () => {
  await rm(evidenceDir, { recursive: true, force: true })
})

beforeEach(async () => {
  ds = await resetTowerStore(null)
  resetTowerState()
  persistence = testPersistence()
  setTowerPersistence(persistence)
  clock = manualClock()
  order = []
  probe = vi.fn(async () => undefined)
  reload = vi.fn(async () => {
    order.push(`reload:${broker.connections()}`)
  })
  broker = fakeBroker()
})

afterEach(async () => {
  await ingestion?.stop()
  ingestion = undefined
  persistence.hold = false
  persistence.release()
  await ingestIdle()
  resetIngestPolicy()
  setTowerPersistence(null)
})

async function start(withReload = true): Promise<EdgeIngestion> {
  ingestion = await startTestIngestion(broker, { sleep: clock.sleep, probeDatabase: probe, ...(withReload ? { reloadFromDatabase: reload } : {}) })
  return ingestion
}

const liveFindings = () => towerStore().findings.filter(f => f.source === 'live')
const findingPayload = (init: Parameters<typeof findingData>[0] = {}) => JSON.stringify(edgeEvent('finding', findingData(init)))
const acked = (id: number) => broker.acks.some(a => a.messageId === id)
const committedKinds = () => persistence.commits.flat().map(c => c.kind)
const logLines = () => vi.mocked(console.info).mock.calls.map(c => String(c[0]))

/** Makes the commit fail 4 times (1 try and 3 retries) and lets each retry wait end. */
async function exhaustRetries(): Promise<void> {
  persistence.fail = true
  for (let i = 0; i < 3; i++) await clock.next()
  await vi.waitFor(() => expect(ingestStopped()).not.toBeNull())
}

describe('PUBACK after the commit', () => {
  it('acknowledges a QoS 1 message only after the commit of its step', async () => {
    const running = await start()
    persistence.hold = true
    const id = broker.send(FINDING_TOPIC, findingPayload())
    await vi.waitFor(() => expect(persistence.calls).toBe(1))
    // Applied in memory, commit in progress: no PUBACK yet.
    expect(liveFindings()).toHaveLength(1)
    expect(acked(id)).toBe(false)
    persistence.hold = false
    persistence.release()
    await running.idle()
    await vi.waitFor(() => expect(acked(id)).toBe(true))
    expect(committedKinds()).toContain('finding.added')
    expect(broker.acks).toEqual([{ messageId: id, qos: 1, arrivedLink: 1, ackLink: 1 }])
  })

  it('acknowledges a definitive rejection: invalid, unknown point and duplicate', async () => {
    const running = await start()
    const invalid = broker.send(FINDING_TOPIC, '{not json')
    const unknown = broker.send(buildTopic('P-99', 'finding'), JSON.stringify(edgeEvent('finding', findingData({ pointId: 'P-99', cameraId: 'P-99-PTZ-1', zoneId: null }), { pointId: 'P-99' })))
    const payload = findingPayload()
    const first = broker.send(FINDING_TOPIC, payload)
    const duplicate = broker.send(FINDING_TOPIC, payload)
    await running.idle()
    await vi.waitFor(() => expect([invalid, unknown, first, duplicate].every(acked)).toBe(true))
    expect(liveFindings()).toHaveLength(1)
  })

  it('never calls the callback of an earlier connection after the link dropped and came back', async () => {
    const running = await start()
    persistence.hold = true
    const payload = findingPayload()
    const id = broker.send(FINDING_TOPIC, payload)
    await vi.waitFor(() => expect(persistence.calls).toBe(1))
    broker.dropLink()
    persistence.hold = false
    persistence.release()
    await running.idle()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(acked(id)).toBe(false)
    // The broker delivers it again on the new link: a duplicate, acknowledged there.
    const again = broker.send(FINDING_TOPIC, payload)
    await running.idle()
    await vi.waitFor(() => expect(acked(again)).toBe(true))
    expect(broker.acks.every(a => a.arrivedLink === a.ackLink)).toBe(true)
    expect(liveFindings()).toHaveLength(1)
  })

  it('does not hold the client for a QoS 0 message, and holds a QoS 1 message behind it', async () => {
    const running = await start()
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const blocked = enqueueIngest(async () => ds, () => gate)
    const tel = broker.send(TEL_TOPIC, '{}', 0)
    const finding = broker.send(FINDING_TOPIC, findingPayload())
    // The QoS 0 callback ran at once, while the chain is still blocked.
    expect(acked(tel)).toBe(true)
    expect(acked(finding)).toBe(false)
    open()
    await blocked
    await running.idle()
    await vi.waitFor(() => expect(acked(finding)).toBe(true))
  })

  it(`holds the client after ${MAX_PENDING_QOS0} waiting QoS 0 messages instead of dropping one`, async () => {
    const running = await start()
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const blocked = enqueueIngest(async () => ds, () => gate)
    const ids = Array.from({ length: MAX_PENDING_QOS0 + 1 }, () => broker.send(TEL_TOPIC, '{}', 0))
    expect(ids.filter(acked)).toHaveLength(MAX_PENDING_QOS0)
    expect(acked(ids.at(-1)!)).toBe(false)
    open()
    await blocked
    await running.idle()
    await vi.waitFor(() => expect(ids.every(acked)).toBe(true))
  })
})

describe('failure policy of the ingestion', () => {
  it('retries a failed commit after 1 s and acknowledges the message once', async () => {
    const running = await start()
    persistence.fail = true
    const id = broker.send(FINDING_TOPIC, findingPayload())
    await vi.waitFor(() => expect(clock.pending()).toBe(1))
    persistence.fail = false
    expect(await clock.next()).toBe(1000)
    await running.idle()
    await vi.waitFor(() => expect(acked(id)).toBe(true))
    expect(broker.acks.filter(a => a.messageId === id)).toHaveLength(1)
    expect(committedKinds().filter(k => k === 'finding.added')).toHaveLength(1)
    expect(ingestStopped()).toBeNull()
    expect(dbFault()).toBeNull()
  })

  it('stops after 1 s, 2 s and 4 s: no PUBACK, connection closed, health error, later steps refused', async () => {
    const running = await start()
    vi.mocked(console.info).mockClear()
    persistence.fail = true
    const id = broker.send(FINDING_TOPIC, findingPayload())
    await exhaustRetries()
    expect(clock.delays.slice(0, 3)).toEqual([1000, 2000, 4000])
    expect(persistence.calls).toBe(4)
    expect(ingestStopped()).toBe('ingest_commit_failed')
    expect(dbFault()).toBe('ingest_commit_failed')
    expect(broker.closed()).toBe(true)
    await running.idle()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(acked(id)).toBe(false)
    // One stop line: a reason code and a count, no error text of the driver.
    const stops = logLines().filter(l => l.includes('edge_ingest_stopped'))
    expect(stops).toHaveLength(1)
    expect(JSON.parse(stops[0]!)).toMatchObject({ type: 'edge', action: 'edge_ingest_stopped', reason: 'ingest_commit_failed' })
    expect(logLines().join('\n')).not.toContain('gchub_app')
    // A timer step (presence, snapshot schedule) and a machine upload do not run, and do not hang.
    const task = vi.fn()
    await expect(enqueueIngest(async () => ds, task)).rejects.toBeInstanceOf(IngestStoppedError)
    expect(task).not.toHaveBeenCalled()
    const plan = vi.fn(() => null)
    await expect(persistThenApply(async () => ds, plan)).rejects.toBeInstanceOf(IngestStoppedError)
    expect(plan).not.toHaveBeenCalled()
    expect(persistence.calls).toBe(4)
  })

  it('does not make a user action wait while the ingestion is stopped', async () => {
    await start()
    broker.send(FINDING_TOPIC, findingPayload())
    await exhaustRetries()
    persistence.fail = false
    const before = Date.now()
    // The chain is idle at once: the action commits on its own (far under INGEST_WAIT_MS of 5 s).
    await commitChanges([{ kind: 'scope.set', sub: USERS.viewer.sub, scope: ['P-02'] }])
    expect(Date.now() - before).toBeLessThan(1000)
    expect(towerState().scopes.get(USERS.viewer.sub)).toEqual(['P-02'])
  })

  it('probes with backoff, reloads before it connects again, and clears the health fault', async () => {
    const running = await start()
    broker.send(FINDING_TOPIC, findingPayload())
    await exhaustRetries()
    probe.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'))
    // Three probes: two fail, the third answers.
    const backoff = [await clock.next(), await clock.next(), await clock.next()]
    await running.recovered()
    expect(probe).toHaveBeenCalledTimes(3)
    expect(backoff[0]).toBeGreaterThanOrEqual(1000)
    expect(backoff[1]).toBeGreaterThanOrEqual(2000)
    expect(backoff[2]).toBeGreaterThanOrEqual(4000)
    expect(backoff.every(ms => ms <= 36_000)).toBe(true)
    // The reload ran while only the first connection existed: before the new connection.
    expect(order).toEqual(['reload:1'])
    expect(broker.connections()).toBe(2)
    expect(broker.closed()).toBe(false)
    expect(ingestStopped()).toBeNull()
    expect(dbFault()).toBeNull()
    expect(logLines().some(l => l.includes('edge_ingest_resumed'))).toBe(true)
  })

  it('stays stopped and probes again when the reload fails', async () => {
    const running = await start()
    broker.send(FINDING_TOPIC, findingPayload())
    await exhaustRetries()
    reload.mockRejectedValueOnce(new Error('down'))
    await clock.next()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(ingestStopped()).not.toBeNull()
    expect(broker.connections()).toBe(1)
    await clock.next()
    await running.recovered()
    expect(reload).toHaveBeenCalledTimes(2)
    expect(broker.connections()).toBe(2)
    expect(dbFault()).toBeNull()
  })

  it('applies the redelivered message once after a reload from the database', async () => {
    reload.mockImplementation(reloadedStore)
    const running = await start()
    const payload = findingPayload()
    const first = broker.send(FINDING_TOPIC, payload)
    await exhaustRetries()
    // The memory has the finding; the database does not.
    expect(liveFindings()).toHaveLength(1)
    persistence.fail = false
    await clock.next()
    await running.recovered()
    // The reload removed the finding that the database does not have.
    expect(liveFindings()).toHaveLength(0)
    const again = broker.send(FINDING_TOPIC, payload)
    const third = broker.send(FINDING_TOPIC, payload)
    await running.idle()
    await vi.waitFor(() => expect(acked(again) && acked(third)).toBe(true))
    expect(acked(first)).toBe(false)
    expect(liveFindings()).toHaveLength(1)
    expect(committedKinds().filter(k => k === 'finding.added')).toHaveLength(1)
  })

  it('without a reload, the store sees the redelivered message as a repeat and acknowledges it', async () => {
    const running = await start(false)
    const payload = findingPayload()
    broker.send(FINDING_TOPIC, payload)
    await exhaustRetries()
    persistence.fail = false
    await clock.next()
    await running.recovered()
    expect(logLines().some(l => l.includes('edge_ingest_reload_skipped'))).toBe(true)
    const again = broker.send(FINDING_TOPIC, payload)
    await running.idle()
    await vi.waitFor(() => expect(acked(again)).toBe(true))
    expect(liveFindings()).toHaveLength(1)
  })
})

describe('classifyCommitFailure', () => {
  it.each([
    ['a duplicate key as Kysely rejects it (array of 2627 and 3621)', duplicateKey(), { kind: 'data', number: 2627 }],
    ['a foreign key conflict in an AggregateError', new AggregateError([requestError(547)]), { kind: 'data', number: 547 }],
    ['a truncation', requestError(2628), { kind: 'data', number: 2628 }],
    ['a conversion', requestError(245), { kind: 'data', number: 245 }],
    ['a refusal of the mapping (writers)', new TowerPersistenceDataError('invalid_instant'), { kind: 'data', number: null }],
    ['a first-wins conflict of the writers', new TowerWriteConflictError('finding_review'), { kind: 'data', number: null }],
    ['a commit timeout', new CommitTimeoutError(), { kind: 'transient', reason: 'ingest_commit_timeout' }],
    ['a socket error', Object.assign(new Error('x'), { code: 'ESOCKET' }), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['an Azure transient number', requestError(40613), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a deadlock victim', requestError(1205), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a data error with a deadlock in the same batch', [requestError(2627), requestError(1205)], { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a permission error (not one message: it takes the stop path)', requestError(229), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['an unknown server number', requestError(50000), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a number without the EREQUEST code', Object.assign(new Error('x'), { number: 2627 }), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a non-database error', new RangeError('invalid instant'), { kind: 'transient', reason: 'ingest_commit_failed' }],
    ['a value that is not an error', 'boom', { kind: 'transient', reason: 'ingest_commit_failed' }],
  ])('%s', (_name, error, expected) => {
    expect(classifyCommitFailure(error)).toEqual(expected)
  })
})

describe('quarantine of a commit that can never succeed', () => {
  it('quarantines a message with a data error: no retry, no stop, acknowledged, reloaded and counted', async () => {
    reload.mockImplementation(reloadedStore)
    const running = await start()
    vi.mocked(console.info).mockClear()
    persistence.fail = true
    persistence.failWith = duplicateKey()
    const event = edgeEvent('finding', findingData())
    const id = broker.send(FINDING_TOPIC, JSON.stringify(event))
    await running.idle()
    await vi.waitFor(() => expect(acked(id)).toBe(true))
    expect(persistence.calls).toBe(1)
    expect(clock.delays).toEqual([])
    expect(ingestStopped()).toBeNull()
    expect(dbFault()).toBeNull()
    expect(broker.closed()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    // The reload removed the applied change that the database does not have.
    expect(liveFindings()).toHaveLength(0)
    expect(ingestStats().quarantined).toBe(1)
    const lines = logLines().filter(l => l.includes('edge_message_quarantined'))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'edge', action: 'edge_message_quarantined', reason: 'data_error', errorNumber: 2627, eventId: event.id, eventType: event.type, pointId: 'P-01' })
    // Never the payload and never the text of the driver.
    expect(lines[0]).not.toContain(event.data.findingId)
    expect(logLines().join('\n')).not.toContain('gchub_app')
    // The ingestion goes on.
    persistence.fail = false
    const next = broker.send(FINDING_TOPIC, findingPayload())
    await running.idle()
    await vi.waitFor(() => expect(acked(next)).toBe(true))
    expect(committedKinds()).toContain('finding.added')
  })

  it('drops a timer step with a data error: one edge_step_failed line, a reload, and the chain goes on', async () => {
    await start()
    vi.mocked(console.info).mockClear()
    persistence.fail = true
    persistence.failWith = requestError(547)
    const step = enqueueIngest(async () => ds, store => store.setSnapshotSchedule({ sinceMs: Date.now(), periodMs: 30_000 }))
    await expect(step).rejects.toEqual(expect.objectContaining({ name: 'IngestStepDroppedError', quarantined: false }))
    await expect(step).rejects.toBeInstanceOf(IngestStepDroppedError)
    expect(reload).toHaveBeenCalledTimes(1)
    const lines = logLines().filter(l => l.includes('edge_step_failed'))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({ reason: 'data_error', errorNumber: 547 })
    expect(ingestStopped()).toBeNull()
    expect(ingestStats().quarantined).toBe(0)
    persistence.fail = false
    const task = vi.fn()
    await enqueueIngest(async () => ds, task)
    expect(task).toHaveBeenCalledOnce()
  })

  async function stopAndRecover(running: EdgeIngestion, payload: string): Promise<number> {
    const id = broker.send(FINDING_TOPIC, payload)
    await exhaustRetries()
    await clock.next()
    await running.recovered()
    return id
  }

  it(`quarantines a message in flight at ${MAX_STOPS_PER_MESSAGE} consecutive stops instead of stopping again`, async () => {
    reload.mockImplementation(reloadedStore)
    const running = await start()
    const payload = findingPayload()
    await stopAndRecover(running, payload)
    await stopAndRecover(running, payload)
    expect(broker.connections()).toBe(3)
    vi.mocked(console.info).mockClear()
    const third = broker.send(FINDING_TOPIC, payload)
    for (let i = 0; i < 3; i++) await clock.next()
    await running.idle()
    await vi.waitFor(() => expect(acked(third)).toBe(true))
    expect(ingestStopped()).toBeNull()
    expect(dbFault()).toBeNull()
    expect(broker.connections()).toBe(3)
    expect(broker.closed()).toBe(false)
    expect(ingestStats().quarantined).toBe(1)
    expect(liveFindings()).toHaveLength(0)
    expect(JSON.parse(logLines().find(l => l.includes('edge_message_quarantined'))!)).toMatchObject({ reason: 'repeated_stop', errorNumber: null, pointId: 'P-01' })
  })

  it('restarts the count of stops when another message commits', async () => {
    reload.mockImplementation(reloadedStore)
    const running = await start()
    const payload = findingPayload()
    await stopAndRecover(running, payload)
    persistence.fail = false
    const other = broker.send(FINDING_TOPIC, findingPayload())
    await running.idle()
    await vi.waitFor(() => expect(acked(other)).toBe(true))
    await stopAndRecover(running, payload)
    // Without the restart this would be the third stop of the message: a quarantine.
    const again = broker.send(FINDING_TOPIC, payload)
    await exhaustRetries()
    expect(ingestStopped()).toBe('ingest_commit_failed')
    expect(acked(again)).toBe(false)
    expect(ingestStats().quarantined).toBe(0)
  })
})

describe('health events after a reload', () => {
  it('refuses a redelivered health event that the store holds, and acknowledges it', async () => {
    const running = await start()
    const down = { component: 'camera', cameraId: 'P-01-PAN-1', status: 'down', reason: 'video_loss', observedAt: new Date().toISOString() }
    const payload = JSON.stringify(edgeEvent('health', down))
    const before = towerStore().healthLog.get('P-01')?.length ?? 0
    const first = broker.send(buildTopic('P-01', 'health'), payload)
    await running.idle()
    // A reload from the database resets the dedupe of the ingestor: only the store can see the repeat.
    running.ingestor.resetDedup()
    const again = broker.send(buildTopic('P-01', 'health'), payload)
    await running.idle()
    await vi.waitFor(() => expect(acked(first) && acked(again)).toBe(true))
    expect(towerStore().healthLog.get('P-01')).toHaveLength(before + 1)
    expect(committedKinds().filter(k => k === 'health.added')).toHaveLength(1)
  })
})
