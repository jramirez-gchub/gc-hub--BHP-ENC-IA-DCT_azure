import { beforeEach, describe, expect, it } from 'vitest'
import type { AuthContext } from '~~/server/utils/authz'
import { findPersonFields } from '../../shared/tower-compute'
import { auditQuerySchema, eventRuleCreateSchema, isAuditAction, eventRuleUpdateSchema, userScopeSchema, zoneChanges, zoneCreateSchema, zoneIdFor, zonePublishSchema, zoneUpdateSchema } from '../../shared/tower-config'
import type { TowerStore } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { SEED_MANIFEST } from '../tests/seed-data'
import { ZONE_ID } from '../../shared/tower'
import { auditPage, createZone, MAX_ZONES_PER_POINT, deleteZone, discardDraft, eventRules, modelsView, polygonInsidePlan, publishedZones, publishZones, restoreVersion, saveZone, usersView, zonePointId, zonesView, zoneVersions } from './tower-config'

const auth = { user: { sub: 'admin', name: 'Ana Admin', roles: ['admin'] }, permissions: [] } as unknown as AuthContext

let ds: TowerStore
beforeEach(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})

const zone = { name: 'Z-Acceso', kind: 'monitoring', polygon: [[-45, 30], [-10, 32], [-8, 0], [-44, -2]], activeEventTypeIds: ['no_helmet', 'no_vest', 'phone_use'], schedule: 'always' }

describe('zone schemas', () => {
  it('accepts a valid zone and rounds the coordinates to 0.1 m', () => {
    expect(zoneUpdateSchema.parse({ ...zone, polygon: [[1.234, 2], [3, 4.06], [5, 6]] }).polygon).toEqual([[1.2, 2], [3, 4.1], [5, 6]])
    expect(zoneUpdateSchema.safeParse({ ...zone, schedule: '08:00-20:00' }).success).toBe(true)
    // The zones of the inventory reach 150 m and 16 vertices: an unchanged zone of the inventory is a valid update.
    expect(zoneUpdateSchema.safeParse({ ...zone, polygon: Array.from({ length: 32 }, (_, i) => [150 - i, 232 - i]) }).success).toBe(true)
  })

  it('rejects invalid zones', () => {
    const bad = [
      { polygon: [[0, 0], [1, 1]] },
      { polygon: Array.from({ length: 33 }, (_, i) => [i, i]) },
      { polygon: [[0, 0], [1, 1], [1001, 0]] },
      { kind: 'private' },
      { activeEventTypeIds: ['no_helmet', 'no_helmet'] },
      { activeEventTypeIds: ['face_recognition'] },
      { schedule: 'de noche' },
      { name: '<script>' },
      { name: 'ab' },
      { ownerSub: 'x' },
    ]
    for (const patch of bad) expect(zoneUpdateSchema.safeParse({ ...zone, ...patch }).success).toBe(false)
    expect(zoneCreateSchema.safeParse({ ...zone, pointId: 'P-1' }).success).toBe(false)
    expect(zonePublishSchema.safeParse({ pointId: 'P-01', reason: 'ok' }).success).toBe(false)
    expect(zonePublishSchema.safeParse({ pointId: 'P-01' }).success).toBe(false)
  })

  it('checks the other configuration schemas', () => {
    expect(eventRuleUpdateSchema.safeParse({ id: 'no_helmet', severity: 'critical', minConfidence: 0.85, active: true }).success).toBe(true)
    expect(eventRuleUpdateSchema.safeParse({ id: 'no_helmet', severity: 'critical', minConfidence: 0.2, active: true }).success).toBe(false)
    expect(eventRuleUpdateSchema.safeParse({ id: 'unknown', severity: 'critical', minConfidence: 0.8, active: true }).success).toBe(false)
    expect(eventRuleCreateSchema.safeParse({ label: 'Sin arnés en altura', severity: 'critical', rule: 'Persona sin arnés sobre 1,8 m de altura' }).success).toBe(true)
    expect(eventRuleCreateSchema.safeParse({ label: '<b>x</b>', severity: 'critical', rule: 'Regla de prueba larga' }).success).toBe(false)
    expect(userScopeSchema.safeParse({ pointScope: 'all' }).success).toBe(true)
    expect(userScopeSchema.safeParse({ pointScope: ['P-01', 'P-02'] }).success).toBe(true)
    expect(userScopeSchema.safeParse({ pointScope: ['P-01', 'P-01'] }).success).toBe(false)
    expect(userScopeSchema.safeParse({ pointScope: 'none' }).success).toBe(false)
    expect(auditQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false)
    expect(auditQuerySchema.safeParse({ action: 'DROP TABLE' }).success).toBe(false)
  })
})

describe('zoneChanges and zoneIdFor', () => {
  const base = { id: 'Z-P01-ACC', name: 'Z-Acceso', kind: 'monitoring' as const, polygon: [[0, 0], [10, 0], [10, 10]] as [number, number][], activeEventTypeIds: ['no_helmet' as const], schedule: 'always' }

  it('describes each kind of change', () => {
    expect(zoneChanges([base], [base])).toEqual([])
    expect(zoneChanges([base], [{ ...base, polygon: [[0, 0], [10, 0], [10, 12]] }])).toEqual(['Edita 1 vértice de Z-Acceso'])
    expect(zoneChanges([base], [{ ...base, polygon: [...base.polygon, [0, 10]] }])).toEqual(['Agrega 1 vértice a Z-Acceso'])
    expect(zoneChanges([base], [{ ...base, kind: 'restricted', activeEventTypeIds: ['no_vest'], schedule: '08:00-20:00', name: 'Z-Puerta' }])).toEqual([
      'Cambia el nombre de Z-Acceso a Z-Puerta',
      'Cambia el tipo de Z-Puerta a zona restringida',
      'Activa "Sin chaleco reflectante" en Z-Puerta',
      'Desactiva "Sin casco" en Z-Puerta',
      'Cambia el horario de Z-Puerta a 08:00-20:00',
    ])
    expect(zoneChanges([base], [])).toEqual(['Elimina la zona Z-Acceso'])
    expect(zoneChanges([], [base])).toEqual(['Crea la zona Z-Acceso (zona de monitoreo, 3 vértices)'])
  })

  it('builds a valid, free zone id', () => {
    expect(zoneIdFor('P-01', 'Z-Bodega norte', new Set())).toBe('Z-P01-BOD')
    expect(zoneIdFor('P-01', 'Z-Bodega norte', new Set(['Z-P01-BOD']))).toBe('Z-P01-BODA')
    // 27 zones with the same start of the name still get an id (campaign TD: "Too many zones" before the limit).
    const taken = new Set(['Z-P01-BOD', ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(l => `Z-P01-BOD${l}`)])
    expect(zoneIdFor('P-01', 'Z-Bodega sur', taken)).toBe('Z-P01-BOAA')
    expect(zoneIdFor('P-01', 'Z-Bodega sur', taken)).toMatch(ZONE_ID)
    expect(zoneIdFor('P-02', '12', new Set())).toMatch(/^Z-P02-[A-Z]{2,4}$/)
    expect(zonePointId('Z-P03-ACO')).toBe('P-03')
  })
})

describe('zones (P9)', () => {
  it('starts with the zones of the inventory, at the version that the edge reports, without a draft', () => {
    const p1 = zonesView(ds, 'P-01')
    expect(p1).toMatchObject({ publishedVersion: 3, draft: null, delivery: 'delivered', pointOnline: true })
    expect(p1.items.map(z => z.id).sort()).toEqual(['Z-P01-ACC', 'Z-P01-CRU', 'Z-P01-EXC', 'Z-P01-EXE', 'Z-P01-PAS'])
    expect(zonesView(ds, 'P-02')).toMatchObject({ publishedVersion: 2, draft: null })
    expect(zoneVersions(ds, 'P-01').map(v => [v.version, v.status, v.by.sub])).toEqual([[3, 'delivered', 'system']])
  })

  it('keeps a change as a draft until it is published', async () => {
    const before = publishedZones(ds, 'P-02').find(z => z.id === 'Z-P02-BER')!
    const moved = before.polygon.map((p, i) => (i === 0 ? [p[0] + 2, p[1]] : p)) as [number, number][]
    expect(await saveZone(ds, 'Z-P02-BER', { name: before.name, kind: before.kind, polygon: moved, activeEventTypeIds: before.activeEventTypeIds, schedule: before.schedule })).toBe(true)
    expect(zonesView(ds, 'P-02').draft).toEqual({ version: 3, changes: [`Edita 1 vértice de ${before.name}`] })
    // The published version, used by the other screens, did not change.
    expect(publishedZones(ds, 'P-02').find(z => z.id === 'Z-P02-BER')!.polygon).toEqual(before.polygon)

    const version = await publishZones(ds, auth, 'P-02', 'Ajuste por avance del frente.')
    expect(version).toMatchObject({ version: 3, status: 'delivered', reason: 'Ajuste por avance del frente.', by: { sub: 'admin' } })
    expect(publishedZones(ds, 'P-02').find(z => z.id === 'Z-P02-BER')!.polygon).toEqual(moved)
    expect(zonesView(ds, 'P-02')).toMatchObject({ publishedVersion: 3, draft: null })
    expect(await publishZones(ds, auth, 'P-02', 'Sin cambios nuevos.')).toBeNull()
  })

  it('drops a draft that is equal to the published version', async () => {
    const z = publishedZones(ds, 'P-03')[0]!
    await saveZone(ds, z.id, { name: 'Z-Otro nombre', kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule })
    expect(zonesView(ds, 'P-03').draft).not.toBeNull()
    await saveZone(ds, z.id, { name: z.name, kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule })
    expect(zonesView(ds, 'P-03').draft).toBeNull()
    expect(await saveZone(ds, 'Z-P03-XXX', { name: 'Z-Nada', kind: 'monitoring', polygon: z.polygon, activeEventTypeIds: [], schedule: 'always' })).toBe(false)
  })

  it('creates, deletes and discards zones in the draft', async () => {
    const count = publishedZones(ds, 'P-02').length
    const removed = publishedZones(ds, 'P-02').find(z => z.id === 'Z-P02-CAM')!
    const created = await createZone(ds, { pointId: 'P-02', name: 'Z-Bodega', kind: 'restricted', polygon: [[0, 0], [10, 0], [10, 10]], activeEventTypeIds: ['restricted_zone_entry'], schedule: 'always' })
    expect(created?.id).toBe('Z-P02-BOD')
    expect(created?.cameraIds).toEqual(ds.inventory.get('P-02')!.data.cameras.map(c => c.cameraId))
    expect(created?.cameraIds.length).toBeGreaterThan(1)
    expect(await deleteZone(ds, 'Z-P02-CAM')).toBe(true)
    expect(zonesView(ds, 'P-02').draft?.changes).toEqual(['Crea la zona Z-Bodega (zona restringida, 3 vértices)', `Elimina la zona ${removed.name}`])
    expect(await discardDraft(ds, 'P-02')).toBe(true)
    expect(zonesView(ds, 'P-02').draft).toBeNull()
    expect(publishedZones(ds, 'P-02')).toHaveLength(count)
  })

  it('hides the draft from users without the configuration permission', async () => {
    const z = publishedZones(ds, 'P-01')[0]!
    await saveZone(ds, z.id, { name: 'Z-Borrador', kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule })
    const reader = zonesView(ds, 'P-01', false)
    expect(reader.draft).toBeNull()
    expect(reader.items).toEqual(reader.published)
    expect(zoneVersions(ds, 'P-01', false).some(v => v.status === 'draft')).toBe(false)
    expect(zonesView(ds, 'P-01').draft).not.toBeNull()
  })

  it('creates zones with the same start of the name up to the limit of zones per point', async () => {
    const start = publishedZones(ds, 'P-02').length
    let created = 0
    while (await createZone(ds, { pointId: 'P-02', name: `Z-Lim ${created}`, kind: 'monitoring', polygon: [[0, 0], [5, 0], [5, 5]], activeEventTypeIds: [], schedule: 'always' })) created++
    expect(created).toBe(MAX_ZONES_PER_POINT - start)
  })

  it('limits the zones of a point', async () => {
    const zone = { pointId: 'P-02', name: 'Z-Extra', kind: 'monitoring' as const, polygon: [[0, 0], [5, 0], [5, 5]] as [number, number][], activeEventTypeIds: [], schedule: 'always' }
    const start = publishedZones(ds, 'P-02').length
    let created = 0
    const name = (i: number) => `Z-${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}Q`
    while (await createZone(ds, { ...zone, name: name(created) })) created++
    expect(created).toBe(MAX_ZONES_PER_POINT - start)
  })

  it('leaves the version pending if the point has no link (P-04 at the end of the history)', async () => {
    const z = publishedZones(ds, 'P-04')[0]!
    await saveZone(ds, z.id, { name: z.name, kind: z.kind, polygon: z.polygon, activeEventTypeIds: [], schedule: z.schedule })
    expect(zonesView(ds, 'P-04').pointOnline).toBe(false)
    expect((await publishZones(ds, auth, 'P-04', 'Desactiva reglas en mantención.'))?.status).toBe('pending_delivery')
    expect(zonesView(ds, 'P-04').delivery).toBe('pending_delivery')
  })

  it('restores a version that has stored zones, as a draft', async () => {
    const z = publishedZones(ds, 'P-03')[0]!
    await saveZone(ds, z.id, { name: 'Z-Acopio nuevo', kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule })
    await publishZones(ds, auth, 'P-03', 'Cambio de nombre de prueba.')
    expect(zoneVersions(ds, 'P-03').map(v => [v.version, v.restorable])).toEqual([[2, false], [1, true]])
    expect(await restoreVersion(ds, 'P-03', 1)).toBe(true)
    expect(zonesView(ds, 'P-03').draft?.changes).toEqual([`Cambia el nombre de Z-Acopio nuevo a ${z.name}`])
    // A version that the server never stored cannot be restored.
    expect(await restoreVersion(ds, 'P-01', 1)).toBe(false)
  })

  it('does not restore the published version, which the history marks as not restorable (D-TD-03)', async () => {
    const published = zonesView(ds, 'P-03').publishedVersion
    expect(zoneVersions(ds, 'P-03').find(v => v.version === published)?.restorable).toBe(false)
    expect(await restoreVersion(ds, 'P-03', published)).toBe(false)
    expect(zonesView(ds, 'P-03').draft).toBeNull()
  })

  it('names the user who last changed the draft in the draft row of the history (D-TD-04)', async () => {
    const z = publishedZones(ds, 'P-03')[0]!
    const ana = { sub: 'admin', name: 'Ana Admin', initials: 'AA' }
    const otro = { sub: 'u-test-admin-2', name: 'Otra Admin', initials: 'OA' }
    await saveZone(ds, z.id, { name: 'Z-Borrador uno', kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule }, ana)
    expect(zoneVersions(ds, 'P-03')[0]).toMatchObject({ status: 'draft', by: ana })
    await createZone(ds, { pointId: 'P-03', name: 'Z-Nueva', kind: 'monitoring', polygon: [[0, 0], [5, 0], [5, 5]], activeEventTypeIds: [], schedule: 'always' }, otro)
    expect(zoneVersions(ds, 'P-03')[0]).toMatchObject({ status: 'draft', by: otro })
    // A new draft after a discard has a new author.
    await discardDraft(ds, 'P-03')
    await deleteZone(ds, z.id, ana)
    expect(zoneVersions(ds, 'P-03')[0]).toMatchObject({ status: 'draft', by: ana })
    await publishZones(ds, auth, 'P-03', 'Publicación de prueba.')
    expect(zoneVersions(ds, 'P-03')[0]).toMatchObject({ status: 'delivered', by: { sub: 'admin' } })
    await restoreVersion(ds, 'P-03', 1, otro)
    expect(zoneVersions(ds, 'P-03')[0]).toMatchObject({ status: 'draft', by: otro })
  })

  it('accepts a polygon only inside the site plan of the point', () => {
    const extent = ds.inventory.get('P-04')!.data.plan!.extent
    expect(polygonInsidePlan(ds, 'P-04', [[0, 0], [10, 0], [10, 10]])).toBe(true)
    expect(polygonInsidePlan(ds, 'P-04', [[extent.minX, extent.minY], [extent.maxX, extent.minY], [extent.maxX, extent.maxY]])).toBe(true)
    // The case of the test campaign: a vertex at 900 m.
    expect(polygonInsidePlan(ds, 'P-04', [[900, 900], [950, 900], [950, 950]])).toBe(false)
    expect(polygonInsidePlan(ds, 'P-04', [[0, 0], [10, 0], [10, extent.maxY + 0.1]])).toBe(false)
    expect(polygonInsidePlan(ds, 'P-04', [[0, 0], [extent.minX - 0.1, 0], [10, 10]])).toBe(false)
    // Every zone of the inventory is inside its plan.
    for (const pointId of ['P-01', 'P-02', 'P-03', 'P-04']) {
      for (const z of publishedZones(ds, pointId)) expect(polygonInsidePlan(ds, pointId, z.polygon), z.id).toBe(true)
    }
  })
})

describe('audit actions', () => {
  it('knows every action that the server writes and every action of the seed, and refuses any other filter', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = new URL('..', import.meta.url).pathname
    const sources = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') && !e.parentPath.includes('tests'))
      .map(e => readFileSync(join(e.parentPath, e.name), 'utf8'))
    // `audit`, `auditDenied` (refused requests) and `auditChange` (an entry in the commit of its action).
    const literal = sources.flatMap(text => [...text.matchAll(/audit(?:Denied|Change)?\(event, auth, '([a-z_.]+)'/g)].map(m => m[1]!))
    // Actions built from a template in the handlers.
    const built = ['evidence_view_image', 'evidence_view_clip', 'evidence_view_thumbnail', 'finding_confirmed', 'finding_dismissed', 'finding_escalated', 'ptz_move', 'ptz_zoom', 'ptz_preset', 'ptz_home']
    const seeded = ds.seedAudit.map(e => e.action)
    expect(literal.length).toBeGreaterThan(15)
    for (const action of [...literal, ...built, ...seeded]) expect(isAuditAction(action), action).toBe(true)
    for (const action of ['bogus', 'DROP TABLE', 'toString', '__proto__', 'constructor']) {
      expect(auditQuerySchema.safeParse({ action }).success, action).toBe(false)
    }
    expect(auditQuerySchema.safeParse({ action: 'zone_publish' }).success).toBe(true)
  })
})

describe('event rules, users, models and audit (P9)', () => {
  it('starts the event rules from the catalog in code, a copy per process', () => {
    const rules = eventRules()
    expect(rules.map(r => r.id)).toEqual(['no_helmet', 'no_vest', 'restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone', 'phone_use'])
    expect(rules.find(r => r.id === 'person_vehicle_proximity')?.params).toEqual({ distanceM: 12 })
    expect(rules.find(r => r.id === 'phone_use')?.severity).toBe('non_critical')
  })

  it('lists the known users (seed actors and session users) with roles and scope, and the active points', () => {
    const res = usersView(ds, auth)
    expect(res.items.find(u => u.sub === 'u-analyst-03')).toMatchObject({ roles: ['analyst'], pointScope: ['P-01', 'P-02'] })
    expect(res.items.find(u => u.sub === 'admin')).toMatchObject({ name: 'Ana Admin', roles: ['admin'], pointScope: 'all' })
    expect(res.points.map(p => p.id)).toEqual(['P-01', 'P-02', 'P-03', 'P-04'])
  })

  it('shows the model versions of the inventory and the findings, inside the scope, without an invented approval', () => {
    expect(modelsView(ds, 'all').byPoint).toHaveLength(4)
    const scoped = modelsView(ds, ['P-01'])
    expect(scoped.byPoint.map(p => p.pointId)).toEqual(['P-01'])
    expect(scoped.items.find(m => m.status === 'active')).toMatchObject({ id: 'epp-v1.3', points: ['P-01'], approvedByBhp: null })
    expect(scoped.items.find(m => m.status === 'retired')?.id).toBe('epp-v1.2')
    expect(scoped.rules.map(r => [r.id, r.status])).toEqual([['r-05', 'retired'], ['r-07', 'active']])
  })

  it('pages and filters the audit log of the seed, newest first, without IP addresses', () => {
    const all = auditPage(ds, auditQuerySchema.parse({}))
    expect(all.total).toBe(SEED_MANIFEST.counts.audit)
    expect(all.items).toHaveLength(50)
    expect([...all.items].sort((a, b) => b.at.localeCompare(a.at))).toEqual(all.items)
    expect(JSON.stringify(all)).not.toMatch(/"ip"/)
    const publish = auditPage(ds, auditQuerySchema.parse({ action: 'zone_publish' }))
    expect(publish.items.length).toBeGreaterThan(0)
    expect(publish.items.every(r => r.action === 'zone_publish' && r.actionLabel === 'Publicar versión de zonas')).toBe(true)
    expect(auditPage(ds, auditQuerySchema.parse({ user: 'analista', result: 'ok' })).items.every(r => r.user.sub === 'analista')).toBe(true)
    expect([...findPersonFields(all)]).toEqual([])
  })
})
