// Constraints and value round trips (ADR 0025 section 5.4, data model section 1). Runs as the runtime login.
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../schema'
import { appDb, migrateToLatest, ownerDb, refusal, resetData } from './helpers'
import { findingRow, pointRow, zoneRow } from './rows'

let owner: Kysely<Database>
let app: Kysely<Database>

beforeAll(async () => {
  owner = ownerDb()
  await migrateToLatest(owner)
  app = appDb()
})

beforeEach(async () => {
  await resetData(owner)
  await app.insertInto('tower.point').values(pointRow()).execute()
  await app.insertInto('tower.zone').values(zoneRow()).execute()
})

afterAll(async () => {
  await app?.destroy()
  await owner?.destroy()
})

describe('constraints', () => {
  it('refuses a document that is not JSON', async () => {
    const result = await refusal(app.insertInto('tower.zone').values(zoneRow('Z-P01-BAD', 'P-01', { polygon: '[[0,0],[1,1]' })).execute())
    expect(result.number).toBe(547)
    expect(result.message).toMatch(/CHECK constraint "ck_zone_polygon_json"/)
    // NULL passes the check of a nullable JSON column; a bad document does not.
    const finding = findingRow('H-00001')
    await app.insertInto('tower.finding').values(finding).execute()
    await app.insertInto('tower.finding_evidence').values({ finding_id: finding.finding_id, kind: 'clip', announced: true, render: null, source: 'live' }).execute()
    const render = await refusal(app.insertInto('tower.finding_evidence').values({ finding_id: finding.finding_id, kind: 'thumbnail', announced: true, render: 'not json', source: 'live' }).execute())
    expect(render.message).toMatch(/CHECK constraint "ck_finding_evidence_render_json"/)
  })

  it('refuses a text longer than its column, and does not cut it', async () => {
    const result = await refusal(app.insertInto('tower.point').values(pointRow('P-02', { name: 'x'.repeat(81) })).execute())
    expect(result.number).toBe(2628)
    expect(result.message).toMatch(/String or binary data would be truncated in table 'gchub_test\.tower\.point', column 'name'/)
    await app.insertInto('tower.point').values(pointRow('P-02', { name: 'x'.repeat(80) })).execute()
  })

  it('refuses a duplicate idempotency key', async () => {
    const finding = findingRow('H-00001')
    await app.insertInto('tower.finding').values(finding).execute()
    const sameId = await refusal(app.insertInto('tower.finding').values({ ...finding, code: 'H-00002' }).execute())
    expect(sameId.number).toBe(2627)
    expect(sameId.message).toMatch(/Violation of PRIMARY KEY constraint 'pk_finding'/)

    const sameCode = await refusal(app.insertInto('tower.finding').values(findingRow('H-00001')).execute())
    expect(sameCode.number).toBe(2627)
    expect(sameCode.message).toMatch(/Violation of UNIQUE KEY constraint 'uq_finding_code'/)

    const period = { zone_id: 'Z-P01-ACC', period_start: '2026-11-20T12:00:00.000Z', period_end: '2026-11-20T12:05:00.000Z', point_id: 'P-01', hour_start: '2026-11-20T12:00:00.000Z', shift: 'day', condition: 'normal', observations: 10, compliant: 9, no_helmet: 1, no_vest: 0, data_gap: false, source: 'live' } as const
    await app.insertInto('tower.observation_period').values(period).execute()
    expect(await refusal(app.insertInto('tower.observation_period').values(period).execute())).toMatchObject({ number: 2627 })

    const eventId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const health = { event_id: eventId, point_id: 'P-01', component: 'link', status: 'down', observed_at: '2026-11-20T12:00:00.000Z', source: 'live' } as const
    await app.insertInto('tower.health_event').values(health).execute()
    const dupHealth = await refusal(app.insertInto('tower.health_event').values(health).execute())
    expect(dupHealth.number).toBe(2601)
    expect(dupHealth.message).toMatch(/unique index 'ux_health_event_event_id'/)
    // Health events of the seed have no event id: several NULLs are allowed (filtered index).
    await app.insertInto('tower.health_event').values([{ ...health, event_id: null, source: 'seed' }, { ...health, event_id: null, source: 'seed' }]).execute()
  })

  it('refuses a source value outside the list of the model', async () => {
    const result = await refusal(app.insertInto('tower.point').values(pointRow('P-03', { source: 'bogus' as never })).execute())
    expect(result.number).toBe(547)
    expect(result.message).toMatch(/CHECK constraint "ck_point_source"/)
    // Binary collation: the check is case sensitive.
    expect(await refusal(app.insertInto('tower.point').values(pointRow('P-03', { source: 'SEED' as never })).execute())).toMatchObject({ number: 547 })
  })

  it('refuses a second seed import', async () => {
    const row = { seed_now: '2026-11-20T00:00:00.000Z', generated_at: '2026-11-20T00:00:00.000Z', seed: '42', window_days: 30, counts: '{}', imported_at: '2026-11-20T00:00:00.000Z' }
    await app.insertInto('tower.seed_import').values({ import_id: 1, ...row }).execute()
    expect(await refusal(app.insertInto('tower.seed_import').values({ import_id: 2, ...row }).execute())).toMatchObject({ number: 547 })
  })
})

describe('round trips', () => {
  it('keeps non-ASCII text and emoji exactly, and counts length like JavaScript (UTF-16 code units)', async () => {
    const title = 'Señalética caída en acceso Ñandú – “norte” 🦺⛑️ 测试 Ω'
    await app.insertInto('tower.incident').values({ incident_id: 'INC-0001', point_id: 'P-01', component: 'link', title, opened_at: '2026-11-20T12:00:00.000Z', status: 'open', source: 'user' }).execute()
    const row = await app.selectFrom('tower.incident').select('title').where('incident_id', '=', 'INC-0001').executeTakeFirstOrThrow()
    expect(row.title).toBe(title)

    // nvarchar(80) holds 80 UTF-16 code units: the same count as `string.length` (Zod `max`).
    const emojiName = '🦺'.repeat(40)
    expect(emojiName.length).toBe(80)
    await app.insertInto('tower.point').values(pointRow('P-04', { name: emojiName })).execute()
    expect((await app.selectFrom('tower.point').select('name').where('point_id', '=', 'P-04').executeTakeFirstOrThrow()).name).toBe(emojiName)
    expect(await refusal(app.insertInto('tower.point').values(pointRow('P-05', { name: `${emojiName}a` })).execute())).toMatchObject({ number: 2628 })
  })

  it('keeps an instant written as ISO text with milliseconds exactly (UTC)', async () => {
    // Around the change of time in Chile (America/Santiago): the database stores UTC, so nothing moves.
    const instants = ['2026-04-05T02:59:59.999Z', '2026-04-05T03:00:00.001Z', '2026-09-06T03:59:59.987Z', '2026-11-20T12:34:56.789Z']
    for (const [index, at] of instants.entries()) {
      await app.insertInto('tower.snapshot_receipt').values({ camera_id: `P-01-PTZ-${index}`, received_at: at, source: 'live' }).execute()
    }
    const rows = await app.selectFrom('tower.snapshot_receipt').select(['camera_id', 'received_at']).orderBy('camera_id').execute()
    expect(rows.map(row => row.received_at.toISOString())).toEqual(instants)
    const { rows: text } = await sql<{ at: string }>`SELECT CONVERT(nvarchar(30), received_at, 126) AS at FROM tower.snapshot_receipt WHERE camera_id = N'P-01-PTZ-0'`.execute(app)
    expect(text[0]?.at).toBe('2026-04-05T02:59:59.999')
  })

  it('compares ids exactly: a different case is a different id', async () => {
    expect(await app.selectFrom('tower.point').select('point_id').where('point_id', '=', 'p-01').execute()).toEqual([])
    expect(await app.selectFrom('tower.point').select('point_id').where('point_id', '=', 'P-01').execute()).toEqual([{ point_id: 'P-01' }])
  })

  it('returns uniqueidentifier in upper case and bigint as text', async () => {
    const finding = findingRow('H-00001')
    await app.insertInto('tower.finding').values(finding).execute()
    const row = await app.selectFrom('tower.finding').select('finding_id').where('finding_id', '=', finding.finding_id).executeTakeFirstOrThrow()
    expect(row.finding_id).toBe(finding.finding_id.toUpperCase())
    const counter = await app.selectFrom('tower.counter').select('last_value').where('name', '=', 'finding').executeTakeFirstOrThrow()
    expect(counter.last_value).toBe('0')
  })
})
