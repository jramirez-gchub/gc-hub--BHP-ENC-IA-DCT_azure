import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { inventorySchema } from '@gchub/edge-contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectAllValid, FakeLink, tempDir } from '../edge/test-support.ts'
import { buildInventory } from '../faena/inventory.ts'
import { LightEdge } from './light-edge.ts'
import { Site } from './site.ts'
import { emptySeed, noRender, quietLog, shippedFaena, siteConfig } from './test-support.ts'

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => { for (const c of cleanup.splice(0)) await c() })

async function site(overrides: Record<string, string> = {}) {
  const config = siteConfig(overrides)
  const faena = await shippedFaena()
  const s = new Site({
    config, faena, log: quietLog(), seed: emptySeed(), renderEvidence: noRender,
    episodeTruth: () => { throw new Error('no truth in this test') }, now: () => Date.parse('2026-11-10T15:00:00Z'),
  })
  cleanup.push(async () => {
    for (const p of s.operating) await p.close()
    rmSync(config.dataDir, { recursive: true, force: true })
  })
  return s
}

describe('site composition', () => {
  it('builds one runtime per point: 4 worlds and 6 points that are not activated', async () => {
    const s = await site()
    expect(s.operating.map(p => p.pointId)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
    expect(s.dormantCount).toBe(6)
    const points = s.points()
    expect(points).toHaveLength(10)
    expect(points.filter(p => p.world).map(p => p.pointId)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
    expect(points.filter(p => p.activation === 'not_activated').map(p => p.pointId)).toEqual(['P-05', 'P-06', 'P-07', 'P-08', 'P-09', 'P-10'])
    expect(s.defaultPoint()).toBe('P-01')
    for (const p of s.operating) {
      expect(p.simulation.scenario.point).toBe(p.pointId)
      expect(p.ctx.config.dataDir.endsWith(`points/${p.pointId}`)).toBe(true)
      expect(p.ctx.config.edge?.point).toBe(p.pointId)
      expect(p.ctx.config.edge?.tlsDir).toBe(`/pki/edge/${p.pointId}`)
    }
    expect(s.context('P-05')).toBeUndefined()
    // Camera ids are unique across points: the shared services route by camera id.
    expect(s.feedsFor('p03-pan1')).toBe(s.operating[2]?.feeds)
    expect(s.feedsFor('p09-pan1')).toBeUndefined()
  })

  it('runs only the points of the filter', async () => {
    const s = await site({ SIM_POINTS: 'P-03,P-07' })
    expect(s.operating.map(p => p.pointId)).toEqual(['P-03'])
    expect(s.points().map(p => p.pointId)).toEqual(['P-03', 'P-07'])
    expect(s.defaultPoint()).toBe('P-03')
  })

  it('keeps points apart: a world command and a camera fault on P-02 leave P-01 as it was', async () => {
    const s = await site()
    for (const p of s.operating) p.startFaults(null)
    const [p1, p2] = s.operating
    if (p1 === undefined || p2 === undefined) throw new Error('missing points')
    const before = JSON.stringify(p1.simulation.world.snapshot())
    p2.simulation.world.setPersonFlag(p2.simulation.world.persons[0]!.id, 'helmet', false)
    p2.simulation.world.setLook('dust')
    await p2.ctx.faults?.start('camera_down', { cameraId: 'p02-ptz1' })
    expect(p2.feeds.mode('p02-ptz1').kind).toBe('down')
    // A camera of another point is not a camera of this point.
    await expect(p2.ctx.faults?.start('camera_down', { cameraId: 'p01-ptz1' })).rejects.toMatchObject({ code: 'not_found' })
    expect(p1.feeds.mode('p01-ptz1').kind).toBe('normal')
    expect(p1.ctx.faults?.snapshot().active).toEqual([])
    expect(p2.ctx.faults?.snapshot().active.map(a => a.id)).toEqual(['camera_down'])
    expect(JSON.stringify(p1.simulation.world.snapshot())).toBe(before)
    await p2.ctx.faults?.stopAll()
  })

  it('lists only the guiones and scenarios of the point', async () => {
    const s = await site()
    for (const p of s.operating) p.startFaults(null)
    const p1 = await s.operating[0]?.ctx.scripts?.list() ?? []
    const p2 = await s.operating[1]?.ctx.scripts?.list() ?? []
    expect(p1.length).toBeGreaterThan(0)
    expect(p1.every(g => g.scenario.startsWith('p01-'))).toBe(true)
    expect(p2).toEqual([])
    await expect(s.operating[1]?.ctx.scripts?.start(p1[0]!.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('answers the truth of an unknown finding with null', async () => {
    const s = await site()
    expect(await s.evidenceTruth(randomUUID())).toBeNull()
  })
})

describe('light edge of a point that is not activated', () => {
  it('publishes its retained state and its inventory on connect, then goes offline on stop', async () => {
    const faena = await shippedFaena()
    const point = faena.points.find(p => p.config.pointId === 'P-07')!
    const dir = tempDir()
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const link = new FakeLink()
    const edge = new LightEdge({ pointId: 'P-07', inventory: () => buildInventory(point.config, null, new Date('2026-11-10T15:00:00Z')), versions: point.config.versions, dataDir: dir, log: quietLog(), link })
    edge.start({ intervals: false })
    expect(link.published).toHaveLength(0)
    link.connect()
    await vi.waitFor(() => expect(link.events('inventory')).toHaveLength(1))
    expect(link.published.map(p => [p.topic, p.options.retain])).toEqual([['gchub/v2/P-07/state', true], ['gchub/v2/P-07/inventory', true]])
    const inventory = inventorySchema.parse(link.events('inventory')[0]?.data)
    expect(inventory).toMatchObject({ pointId: 'P-07', activation: 'not_activated', activatedAt: null, zones: [], zonesVersion: 0 })
    expect(inventory.cameras).toHaveLength(5)
    expect(link.events('state')[0]?.data).toMatchObject({ online: true, cameras: [], zonesVersion: 0 })
    await edge.stop()
    expect(link.events('state').at(-1)?.data).toMatchObject({ online: false })
    expectAllValid(link)
    // The sequence keeps growing across restarts (disk outbox).
    const seqs = [...link.events('state'), ...link.events('inventory')].map(e => e.seq).sort((a, b) => a - b)
    const link2 = new FakeLink()
    const edge2 = new LightEdge({ pointId: 'P-07', inventory: () => inventory, versions: point.config.versions, dataDir: dir, log: quietLog(), link: link2 })
    edge2.start({ intervals: false })
    link2.connect()
    await vi.waitFor(() => expect(link2.events('inventory')).toHaveLength(1))
    expect(Math.min(...link2.events('state').map(e => e.seq))).toBeGreaterThan(seqs.at(-1) ?? 0)
  })
})
