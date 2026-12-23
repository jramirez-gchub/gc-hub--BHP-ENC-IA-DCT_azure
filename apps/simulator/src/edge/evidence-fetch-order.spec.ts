// Order of `evidence.fetch` through the signed command path: the response reaches the broker first, then the
// upload starts. The fake cloud answers the PUT with 404 until it saw the response (hash and size), as the real one.
import { createHash, randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSigningKeyPair, makeEvent, MESSAGE_TYPES, ReplayGuard, signCommand } from '@gchub/edge-contract'
import type { FindingRecipe } from '../history/types.ts'
import { EdgeAgent, RESPONSE_PUBLISH_WAIT_MS } from './agent.ts'
import { EvidenceFetcher } from './evidence-fetch.ts'
import type { RenderedEvidence, UploadRequest } from './evidence-fetch.ts'
import type { PublishOptions } from './link.ts'
import { EvidenceUploader } from './uploader.ts'
import { FakeFindings, FakeLink, fakeClock, makeFinding, makeSimulation, silentLogger, tempDir } from './test-support.ts'

const RESPONSE_TOPIC = 'gchub/v2/P-01/cmd/evidence.fetch/res'

/** Records when the broker confirms a response. With `hold`, command responses wait for `release` (no PUBACK). */
class OrderedLink extends FakeLink {
  readonly order: string[] = []
  hold = false
  readonly #held: (() => void)[] = []

  override async publish(topic: string, payload: string, options: PublishOptions): Promise<void> {
    if (this.hold && topic === RESPONSE_TOPIC) await new Promise<void>(resolve => this.#held.push(resolve))
    await super.publish(topic, payload, options)
    if (topic === RESPONSE_TOPIC) this.order.push('response')
  }

  release(): void {
    this.hold = false
    for (const resolve of this.#held.splice(0)) resolve()
  }
}

const dirs: string[] = []
const rigs: { agent: EdgeAgent, link: OrderedLink, uploader: EvidenceUploader }[] = []
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    r.link.release()
    r.uploader.stop()
    await r.agent.stop()
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function recipe(findingId: string): FindingRecipe {
  return {
    findingId, pointId: 'P-01', scenario: 'p01-demo-guiado.json', cameraId: 'P-01-PTZ-1', simCameraId: 'p01-ptz1', zoneId: 'Z-P01-EXC',
    eventTypeId: 'no_helmet', condition: 'normal', capturedAt: '2026-11-10T12:00:00Z', localHour: 9, location: { x: 1, y: 2 }, groupSize: 1, seed: 7,
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

function rig() {
  const dir = tempDir()
  dirs.push(dir)
  const link = new OrderedLink()
  const clock = fakeClock(new Date().toISOString())
  const cloud = generateSigningKeyPair()
  const log = silentLogger()
  const findings = new FakeFindings()
  const historical = randomUUID()
  const episode = Buffer.from([0xFF, 0xD8, 4, 5, 6, 7, 0xFF, 0xD9])
  const episodePath = join(dir, 'episode.jpg')
  writeFileSync(episodePath, episode)
  const render = (): Promise<RenderedEvidence> => Promise.resolve({
    path: episodePath, sha256: sha256(episode), bytes: episode.length, frame: { width: 1280, height: 720 }, boxes: [{ kind: 'person', bbox: [10, 20, 30, 60] }],
  })
  const fetcher = new EvidenceFetcher({ findings, recipes: new Map([[historical, recipe(historical)]]), render, log })
  // Fake cloud: it knows the expected hash of a file only from a published `evidence.fetch` response.
  const puts: { at: number, findingId: string, status: number }[] = []
  const uploader = new EvidenceUploader({
    dir: join(dir, 'uploads'),
    cloudUrl: 'http://web:3100',
    token: 'test-upload-token-0123456789abcdef',
    pointId: 'P-01',
    log,
    fetch: (url, init) => {
      const findingId = url.split('/').at(-2) ?? ''
      const expected = (init.headers as Record<string, string>)['X-Content-SHA256']
      const known = link.events('cmd_res').some(e => (e.data.result as { sha256?: string } | null)?.sha256 === expected)
      const status = known ? 201 : 404
      puts.push({ at: performance.now(), findingId, status })
      return Promise.resolve({ status })
    },
  })
  // Same wiring as `startEdge` (index.ts).
  const upload = (job: UploadRequest): void => {
    link.order.push('upload')
    uploader.enqueue(job)
    void uploader.runDue()
  }
  const agent = new EdgeAgent({
    pointId: 'P-01', link, simulation: makeSimulation(), findings, dataDir: dir, publicKey: cloud.publicKey,
    replayGuard: new ReplayGuard(), clock: clock.now, referenceNow: () => clock.now().getTime(), uploader: null, log,
    evidenceFetch: request => fetcher.fetch(request, upload),
  })
  agent.start({ intervals: false })
  link.connect()
  const r = { agent, link, uploader, findings, historical, puts, dir, log }
  rigs.push(r)
  /** Delivers a signed `evidence.fetch` request and returns the `performance.now()` of the delivery. */
  const fetch = (findingId: string): number => {
    const time = clock.now()
    const event = makeEvent({
      type: MESSAGE_TYPES.evidenceFetchReq, source: 'gchub/cloud', time: time.toISOString(), seq: 1,
      data: { issuedBy: { sub: 'u', name: 'U' }, reason: null, expiresAt: new Date(time.getTime() + 30_000).toISOString(), jti: randomUUID(), findingId, kind: 'thumbnail' },
    })
    const at = performance.now()
    link.deliver('gchub/v2/P-01/cmd/evidence.fetch/req', JSON.stringify(event), { jws: signCommand(event, cloud.privateKey) }, Buffer.from(event.id))
    return at
  }
  return { ...r, fetch }
}

/** Adds a closed live finding of this edge with its thumbnail on disk. */
function liveFinding(r: ReturnType<typeof rig>): string {
  const finding = makeFinding({ status: 'closed' })
  const path = join(r.dir, 'live.jpg')
  writeFileSync(path, Buffer.from([0xFF, 0xD8, 9, 8, 7, 0xFF, 0xD9]))
  r.findings.paths.set(`${finding.id}/thumbnail`, path)
  r.findings.items.set(finding.id, finding)
  return finding.id
}

describe('evidence.fetch: response before upload', () => {
  it('publishes the response of a live finding, then starts the upload, and the first PUT is accepted', async () => {
    const r = rig()
    const id = liveFinding(r)
    const startedAt = r.fetch(id)
    await vi.waitFor(() => expect(r.puts).toHaveLength(1))
    expect(r.link.order).toEqual(['response', 'upload'])
    expect(r.puts[0]).toMatchObject({ findingId: id, status: 201 })
    // Before the fix the first PUT got 404 and the retry came after the 1000 ms backoff of the uploader.
    const elapsedMs = r.puts[0]!.at - startedAt
    expect(elapsedMs).toBeLessThan(500)
    expect(r.uploader.pending).toBe(0)
  })

  it('publishes the response of a historical (recipe) finding, then starts the upload, and the first PUT is accepted', async () => {
    const r = rig()
    const startedAt = r.fetch(r.historical)
    await vi.waitFor(() => expect(r.puts).toHaveLength(1))
    expect(r.link.order).toEqual(['response', 'upload'])
    expect(r.puts[0]).toMatchObject({ findingId: r.historical, status: 201 })
    expect(r.puts[0]!.at - startedAt).toBeLessThan(500)
    expect(r.uploader.pending).toBe(0)
  })

  it('starts the upload after the bounded wait when the broker never confirms the response', async () => {
    const r = rig()
    r.link.hold = true
    const id = liveFinding(r)
    const startedAt = r.fetch(id)
    await new Promise(resolve => setTimeout(resolve, RESPONSE_PUBLISH_WAIT_MS / 2))
    expect(r.link.order).toEqual([])
    expect(r.puts).toEqual([])
    await vi.waitFor(() => expect(r.puts).toHaveLength(1), { timeout: RESPONSE_PUBLISH_WAIT_MS * 2 })
    expect(r.link.order).toEqual(['upload'])
    expect(r.puts[0]!.at - startedAt).toBeGreaterThanOrEqual(RESPONSE_PUBLISH_WAIT_MS - 50)
    // The cloud has not seen the response yet: 404, and the uploader keeps the job for its retry.
    expect(r.puts[0]).toMatchObject({ findingId: id, status: 404 })
    expect(r.uploader.pending).toBe(1)
    r.link.release()
    await vi.waitFor(() => expect(r.link.order).toEqual(['upload', 'response']))
  }, RESPONSE_PUBLISH_WAIT_MS * 4)
})
