import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { evidenceFetchResponseSchema } from '@gchub/edge-contract'
import { afterEach, describe, expect, it } from 'vitest'
import type { FindingRecipe } from '../history/types.ts'
import { EvidenceFetcher, EvidenceNotFoundError } from './evidence-fetch.ts'
import type { RenderedEvidence, UploadRequest } from './evidence-fetch.ts'
import { FakeFindings, makeFinding, silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function recipe(findingId: string): FindingRecipe {
  return {
    findingId, pointId: 'P-02', scenario: 'p02-camino-acarreo.json', cameraId: 'P-02-PTZ-1', simCameraId: 'p02-ptz1', zoneId: 'Z-P02-BER',
    eventTypeId: 'no_helmet', condition: 'normal', capturedAt: '2026-11-10T12:00:00Z', localHour: 9, location: { x: 1, y: 2 }, groupSize: 1, seed: 7,
  }
}

const request = (findingId: string, kind: 'thumbnail' | 'clip' = 'thumbnail') => ({
  issuedBy: { sub: 'u', name: 'U' }, reason: null, expiresAt: '2026-11-10T12:05:00Z', jti: randomUUID(), findingId, kind,
})

/** Answer of the fetcher as the response data of the contract. */
const asResponse = (outcome: { status: string, errorCode: string | null, result: unknown }) => evidenceFetchResponseSchema.safeParse({
  requestId: randomUUID(), status: outcome.status, errorCode: outcome.errorCode, completedAt: '2026-11-10T12:00:01Z', result: outcome.result,
})

function rig(options: { render?: (r: FindingRecipe, kind: 'thumbnail' | 'clip') => Promise<RenderedEvidence> } = {}) {
  const dir = tempDir()
  dirs.push(dir)
  const findings = new FakeFindings()
  const historical = randomUUID()
  const recipes = new Map([[historical, recipe(historical)]])
  const renders: string[] = []
  const file = join(dir, 'episode.jpg')
  writeFileSync(file, Buffer.from([0xFF, 0xD8, 1, 2, 3]))
  const render = options.render ?? ((r: FindingRecipe, kind: 'thumbnail' | 'clip') => {
    renders.push(`${r.findingId}/${kind}`)
    return Promise.resolve({ path: file, sha256: 'a'.repeat(64), bytes: 5, frame: { width: 1280, height: 720 }, boxes: [{ kind: 'person' as const, bbox: [10, 20, 30, 60] as [number, number, number, number] }], ...(kind === 'clip' ? { durationMs: 6000 } : {}) })
  })
  const fetcher = new EvidenceFetcher({ findings, recipes, render, log: silentLogger() })
  const uploads: UploadRequest[] = []
  return { fetcher, findings, historical, renders, uploads, upload: (job: UploadRequest) => { uploads.push(job) }, dir }
}

describe('evidence.fetch', () => {
  it('answers a live finding with the hash, size, frame and boxes of its file and uploads it again after the response', async () => {
    const r = rig()
    const live = makeFinding({ status: 'closed', point: 'P-02', cameraId: 'p02-ptz1' })
    const path = join(r.dir, 'live.jpg')
    writeFileSync(path, Buffer.from([0xFF, 0xD8, 9]))
    r.findings.paths.set(`${live.id}/thumbnail`, path)
    r.findings.items.set(live.id, live)
    const outcome = await r.fetcher.fetch(request(live.id), r.upload)
    expect(outcome).toMatchObject({ status: 'ok', result: { kind: 'thumbnail', bytes: 3, frame: live.frame, boxes: live.boxes } })
    expect(asResponse(outcome).success).toBe(true)
    // The fetcher never uploads by itself: the upload waits for the published response (`afterResponse`).
    expect(r.uploads).toEqual([])
    expect(outcome.afterResponse).toBeTypeOf('function')
    outcome.afterResponse?.()
    expect(r.uploads).toEqual([{ findingId: live.id, kind: 'thumbnail', path, sha256: (outcome.result as { sha256: string }).sha256, bytes: 3 }])
    expect(r.renders).toEqual([])
    // A clip that is still recording: busy. A closed finding without the file: not_found.
    const open = makeFinding({ status: 'open' })
    r.findings.items.set(open.id, open)
    const busy = await r.fetcher.fetch(request(open.id, 'clip'), r.upload)
    expect(busy).toMatchObject({ status: 'rejected', errorCode: 'busy' })
    const missing = await r.fetcher.fetch(request(live.id, 'clip'), r.upload)
    expect(missing).toMatchObject({ status: 'rejected', errorCode: 'not_found' })
    expect(busy.afterResponse).toBeUndefined()
    expect(missing.afterResponse).toBeUndefined()
  })

  it('renders a historical finding from its recipe and uploads the file of that render after the response', async () => {
    const r = rig()
    const thumb = await r.fetcher.fetch(request(r.historical), r.upload)
    expect(thumb).toMatchObject({ status: 'ok', result: { kind: 'thumbnail', sha256: 'a'.repeat(64), bytes: 5, boxes: [{ kind: 'person', bbox: [10, 20, 30, 60] }] } })
    expect(asResponse(thumb).success).toBe(true)
    const clip = await r.fetcher.fetch(request(r.historical, 'clip'), r.upload)
    expect(clip).toMatchObject({ status: 'ok', result: { kind: 'clip', durationMs: 6000 } })
    expect(asResponse(clip).success).toBe(true)
    expect(r.renders).toEqual([`${r.historical}/thumbnail`, `${r.historical}/clip`])
    expect(r.uploads).toEqual([])
    thumb.afterResponse?.()
    clip.afterResponse?.()
    expect(r.uploads.map(u => u.kind)).toEqual(['thumbnail', 'clip'])
    expect(r.uploads[0]).toMatchObject({ findingId: r.historical, sha256: 'a'.repeat(64), bytes: 5 })
  })

  it('answers not_found for an unknown id or an episode the renderer cannot draw, unsupported without a cloud URL', async () => {
    const r = rig({ render: () => Promise.reject(new EvidenceNotFoundError('no episode')) })
    expect(await r.fetcher.fetch(request(randomUUID()), r.upload)).toMatchObject({ status: 'rejected', errorCode: 'not_found' })
    expect(await r.fetcher.fetch(request(r.historical), r.upload)).toMatchObject({ status: 'rejected', errorCode: 'not_found' })
    expect(await r.fetcher.fetch(request(r.historical), null)).toMatchObject({ status: 'rejected', errorCode: 'unsupported' })
    const broken = rig({ render: () => Promise.reject(new Error('ffmpeg crashed')) })
    const failed = await broken.fetcher.fetch(request(broken.historical), broken.upload)
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'internal' })
    expect(failed.afterResponse).toBeUndefined()
    expect(r.uploads).toEqual([])
    expect(broken.uploads).toEqual([])
  })

  it('runs 2 renders at a time with 8 waiting, answers busy beyond that, and shares a render of the same file', async () => {
    const releases: (() => void)[] = []
    let started = 0
    const ids = Array.from({ length: 12 }, () => randomUUID())
    const dir = tempDir()
    dirs.push(dir)
    const fetcher = new EvidenceFetcher({
      recipes: new Map(ids.map(id => [id, recipe(id)])),
      render: () => {
        started++
        return new Promise(resolve => releases.push(() => resolve({ path: join(dir, 'x'), sha256: 'b'.repeat(64), bytes: 1, frame: { width: 1, height: 1 }, boxes: [] })))
      },
      log: silentLogger(),
    })
    const upload = (): void => {}
    const pending = ids.slice(0, 10).map(id => fetcher.fetch(request(id), upload))
    const shared = fetcher.fetch(request(ids[0]!), upload)
    expect(fetcher.running).toBe(2)
    expect(fetcher.queued).toBe(8)
    expect(await fetcher.fetch(request(ids[10]!), upload)).toMatchObject({ status: 'rejected', errorCode: 'busy' })
    while (releases.length > 0 || fetcher.running > 0) {
      releases.shift()?.()
      await new Promise(resolve => setImmediate(resolve))
    }
    const outcomes = await Promise.all([...pending, shared])
    expect(outcomes.every(o => o.status === 'ok')).toBe(true)
    expect(started).toBe(10)
    expect(fetcher.busyCount).toBe(1)
  })
})
