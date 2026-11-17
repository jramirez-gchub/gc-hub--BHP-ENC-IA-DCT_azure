import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inventoryEventSchema, makeEvent, MAX_MESSAGE_BYTES, MESSAGE_TYPES } from '@gchub/edge-contract'
import { buildInventory, CAMERA_RANGE_M } from './inventory.ts'
import { activationTime, checkFaena, DEFAULT_FAENA_PATH, FaenaError, loadFaena } from './load.ts'
import { faenaSchema } from './schema.ts'
import type { FaenaManifest } from './schema.ts'
import { localParts } from './time.ts'

const NOW = new Date('2026-11-10T15:00:00-03:00')
const rawManifest = (): Record<string, unknown> & { points: Record<string, unknown>[] } => JSON.parse(readFileSync(DEFAULT_FAENA_PATH, 'utf8'))

describe('site manifest', () => {
  it('has 10 points: P-01 to P-04 operating with a live world, P-05 to P-10 not activated', async () => {
    const faena = await loadFaena()
    expect(faena.points.map(p => p.config.pointId)).toEqual(['P-01', 'P-02', 'P-03', 'P-04', 'P-05', 'P-06', 'P-07', 'P-08', 'P-09', 'P-10'])
    const operating = faena.points.filter(p => p.config.activation === 'operating')
    expect(operating.map(p => p.config.pointId)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
    expect(operating.every(p => p.scenario !== null && p.scenario.point === p.config.pointId)).toBe(true)
    expect(new Set(operating.map(p => p.scenario?.id)).size).toBe(4)
    expect(faena.points.filter(p => p.config.activation === 'not_activated').every(p => p.scenario === null)).toBe(true)
  })

  it('keeps the names, fronts and coordinates of the old app fixtures for P-01 to P-04', async () => {
    const faena = await loadFaena()
    const p01 = faena.points[0]?.config
    expect(p01?.name).toBe('Frente Norte · Plataforma 1')
    // Fictitious coordinates (open Pacific Ocean): the site manifest never uses the location of a real site.
    expect(p01?.location).toEqual({ lat: -30, lon: -100 })
    expect(faena.points[3]?.config.name).toBe('Excavación Plataforma 3')
  })

  it('rejects unknown fields, a missing scenario of an operating point and a point out of order', () => {
    const extra = rawManifest()
    extra.extra = 1
    expect(faenaSchema.safeParse(extra).success).toBe(false)
    const noScenario = rawManifest()
    noScenario.points[0] = { ...noScenario.points[0], scenario: null }
    expect(faenaSchema.safeParse(noScenario).success).toBe(false)
    const swapped = rawManifest()
    swapped.points = [swapped.points[1] as Record<string, unknown>, swapped.points[0] as Record<string, unknown>, ...swapped.points.slice(2)]
    expect(faenaSchema.safeParse(swapped).success).toBe(false)
    const notActivated = rawManifest()
    notActivated.points[5] = { ...notActivated.points[5], activatedDaysAgo: 3 }
    expect(faenaSchema.safeParse(notActivated).success).toBe(false)
  })

  it('refuses a profile that does not list exactly the zones of the scenario', async () => {
    const faena = await loadFaena()
    const scenarios = new Map(faena.points.flatMap(p => (p.scenario === null || p.config.scenario === null ? [] : [[p.config.scenario, p.scenario] as const])))
    const manifest: FaenaManifest = structuredClone(faena.manifest)
    const profile = manifest.points[1]?.profile
    if (profile === null || profile === undefined) throw new Error('P-02 has no profile')
    delete profile.zones['Z-P02-BER']
    expect(() => checkFaena(manifest, scenarios)).toThrow(FaenaError)
    expect(() => checkFaena(faena.manifest, new Map())).toThrow(/scenario .* is missing/)
  })

  it('places the activation at 09:00 local time, relative to now', async () => {
    const faena = await loadFaena()
    const p02 = faena.points[1]?.config
    if (p02 === undefined) throw new Error('missing P-02')
    const at = activationTime(p02, NOW.getTime())
    expect(at).not.toBeNull()
    const local = localParts(at ?? 0)
    expect([local.year, local.month, local.day, local.hour, local.minute]).toEqual([2026, 10, 17, 9, 0])
    const p07 = faena.points[6]?.config
    if (p07 === undefined) throw new Error('missing P-07')
    expect(activationTime(p07, NOW.getTime())).toBeNull()
  })
})

describe('inventory of the 10 points', () => {
  it('validates for every point and stays under the message limit', async () => {
    const faena = await loadFaena()
    for (const point of faena.points) {
      const inventory = buildInventory(point.config, point.scenario, NOW)
      const event = makeEvent({ type: MESSAGE_TYPES.inventory, source: `gchub/edge/${point.config.pointId}`, seq: 1, data: inventory })
      expect(inventoryEventSchema.safeParse(event).success).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(event), 'utf8')).toBeLessThan(MAX_MESSAGE_BYTES)
    }
  })

  it('gives an operating point its 5 cameras, its zones and a plan; a point that is not activated has none', async () => {
    const faena = await loadFaena()
    const [p01, , , p04, p05] = faena.points.map(p => buildInventory(p.config, p.scenario, NOW))
    expect(p01?.cameras.map(c => c.cameraId)).toEqual(['P-01-PAN-1', 'P-01-PAN-2', 'P-01-PTZ-1', 'P-01-PTZ-2', 'P-01-PTZ-3'])
    expect(p01?.zones.map(z => z.zoneId).sort()).toEqual(['Z-P01-ACC', 'Z-P01-CRU', 'Z-P01-EXC', 'Z-P01-EXE', 'Z-P01-PAS'])
    expect(p01?.activation).toBe('operating')
    expect(p01?.zonesVersion).toBe(3)
    expect(p01?.plan?.features.length).toBeGreaterThan(5)
    expect(p04?.zones.find(z => z.zoneId === 'Z-P04-TAL')?.kind).toBe('restricted')
    expect(p05).toMatchObject({ activation: 'not_activated', activatedAt: null, zones: [], zonesVersion: 0 })
    // The contract needs 1 panoramic camera at least: a point that is not activated lists the planned layout.
    expect(p05?.cameras.map(c => c.cameraId)).toEqual(['P-05-PAN-1', 'P-05-PAN-2', 'P-05-PTZ-1', 'P-05-PTZ-2', 'P-05-PTZ-3'])
    expect(p05?.cameras.every(c => c.role === 'panoramic' || c.ptz?.presets.length === 0)).toBe(true)
    expect(p05?.plan).toBeUndefined()
  })

  it('converts the camera pose to the contract conventions, with presets on every PTZ and none on a panoramic camera', async () => {
    const faena = await loadFaena()
    const point = faena.points[1]
    if (point?.scenario === null || point === undefined) throw new Error('missing P-02')
    const inventory = buildInventory(point.config, point.scenario, NOW)
    const pan = inventory.cameras.find(c => c.code === 'PAN-1')
    const simPan = point.scenario.cameras.find(c => c.id === 'p02-pan1')
    expect(pan?.role).toBe('panoramic')
    expect(pan?.tiltDeg).toBe(-(simPan?.tilt ?? 0))
    expect(pan?.hfovDeg).toBe(180)
    expect(pan?.rangeM).toBe(CAMERA_RANGE_M.panoramic)
    expect(pan?.ptz).toBeUndefined()
    expect(pan?.label).toBe('Panorámica 180° 1')
    // Back to back: the two panoramic cameras look in opposite directions.
    expect(Math.abs((inventory.cameras.find(c => c.code === 'PAN-2')?.panDeg ?? 0) - (pan?.panDeg ?? 0))).toBe(180)
    for (const code of ['PTZ-1', 'PTZ-2', 'PTZ-3']) {
      const ptz = inventory.cameras.find(c => c.code === code)
      expect(ptz?.role).toBe('ptz')
      expect(ptz?.ptz?.presets.map(p => p.name)).toEqual(['Vigilancia', 'Cruce', 'Berma', 'Camino'])
      expect(ptz?.ptz?.homePreset).toBe(1)
    }
    expect(inventory.cameras.find(c => c.code === 'PTZ-1')?.label).toBe('PTZ-1 · IA')
  })

  it('is the same for the same now', async () => {
    const faena = await loadFaena()
    const point = faena.points[2]
    if (point === undefined) throw new Error('missing P-03')
    expect(JSON.stringify(buildInventory(point.config, point.scenario, NOW))).toBe(JSON.stringify(buildInventory(point.config, point.scenario, new Date(NOW))))
  })
})
