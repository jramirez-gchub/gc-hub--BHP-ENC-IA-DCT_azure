import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { findPersonFields } from '../../shared/ola1-compute'
import { delayMinutes, REPORT_ID, reportsQuerySchema, scheduleUpdateSchema, splitScheduleTime } from '../../shared/ola1-reports'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset, ola1State } from './ola1-mock'
import { simplePdf } from './ola1-pdf'
import { allReports, reportDetail, reportsPage, requestReport } from './ola1-reports'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))
const fixture = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/api/${name}`, 'utf8'))

let ds: Ola1Dataset
beforeAll(async () => {
  ds = await loadOla1Dataset(FIXTURES)
})
const page = (query: Record<string, string> = {}, scope: 'all' | string[] = 'all') => reportsPage(ds, reportsQuerySchema.parse(query), scope)

describe('report schemas', () => {
  const valid = { type: 'daily', time: '06:00', language: 'es', recipients: ['role:hss_bhp'], publishToSharePoint: true, active: true }

  it('accepts a schedule with profiles of the closed list', () => {
    expect(scheduleUpdateSchema.safeParse(valid).success).toBe(true)
    expect(scheduleUpdateSchema.safeParse({ ...valid, type: 'weekly', time: 'lunes 08:00' }).success).toBe(true)
    expect(scheduleUpdateSchema.safeParse({ ...valid, type: 'monthly', time: 'día 3 09:00' }).success).toBe(true)
  })

  it('rejects person names, free text and invalid times', () => {
    expect(scheduleUpdateSchema.safeParse({ ...valid, recipients: ['Juan Pérez'] }).success).toBe(false)
    expect(scheduleUpdateSchema.safeParse({ ...valid, recipients: ['juan@example.com'] }).success).toBe(false)
    expect(scheduleUpdateSchema.safeParse({ ...valid, recipients: [] }).success).toBe(false)
    expect(scheduleUpdateSchema.safeParse({ ...valid, recipients: ['role:hss_bhp', 'role:hss_bhp'] }).success).toBe(false)
    for (const time of ['25:00', '6:00', 'mañana 08:00', 'día 32 09:00', '']) expect(scheduleUpdateSchema.safeParse({ ...valid, time }).success).toBe(false)
    expect(scheduleUpdateSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false)
    expect(reportsQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false)
  })

  it('splits the schedule time and computes the delay', () => {
    expect(splitScheduleTime('lunes 08:00')).toEqual({ day: 'lunes', hour: '08:00' })
    expect(splitScheduleTime('06:00')).toEqual({ day: '', hour: '06:00' })
    expect(splitScheduleTime(null)).toEqual({ day: '', hour: '' })
    expect(delayMinutes({ generatedAt: '2027-02-10T10:42:00Z', dueAt: '2027-02-10T09:30:00Z' }, 0)).toBe(72)
    expect(delayMinutes({ generatedAt: '2027-02-10T09:00:00Z', dueAt: '2027-02-10T09:30:00Z' }, 0)).toBeNull()
    expect(delayMinutes({ generatedAt: null, dueAt: '2027-02-10T09:30:00Z' }, Date.parse('2027-02-10T10:00:00Z'))).toBe(30)
  })
})

describe('reports (P8)', () => {
  it('lists the reports like reports.list.json', () => {
    const expected = fixture('reports.list.json')
    const res = page()
    expect(res.total).toBe(expected.total)
    expect(res.items).toEqual(expected.items)
    expect(res.kpi).toMatchObject(expected.kpi)
    expect(res.countsByType.daily).toBe(30)
    expect(res.fullAccess).toBe(true)
  })

  it('filters by type and delivery', () => {
    expect(page({ type: 'weekly' }).items.every(r => r.type === 'weekly')).toBe(true)
    expect(page({ type: 'daily', delivery: 'late' }).items.map(r => r.delivery)).toEqual(['late'])
    expect(page({ type: 'timelapse' }).items[0]).toMatchObject({ delivery: 'tbd', tbdId: 'TBD-14' })
  })

  it('hides the summary numbers from a user without every point', () => {
    const res = page({}, ['P-01'])
    expect(res.fullAccess).toBe(false)
    expect(res.items.every(r => r.summary === undefined)).toBe(true)
  })

  it('builds the detail like reports.detail.daily.json and gives sections to every type', () => {
    const expected = fixture('reports.detail.daily.json')
    const detail = reportDetail(ds, allReports(ds).find(r => r.id === expected.id)!)
    expect(detail.sections).toEqual(expected.sections)
    expect(detail.downloads).toEqual(expected.downloads)
    const weekly = reportDetail(ds, allReports(ds).find(r => r.type === 'weekly')!)
    expect(weekly.sections.length).toBeGreaterThan(0)
    const timelapse = reportDetail(ds, allReports(ds).find(r => r.type === 'timelapse')!)
    expect(timelapse.downloads).toEqual([])
  })

  it('adds an on-demand report that does not count in KPI-05', () => {
    const before = page()
    const report = requestReport('weekly', 'Semanal · generado a pedido')
    const after = page()
    expect(after.total).toBe(before.total + 1)
    expect(after.items[0]).toMatchObject({ id: report?.id, delivery: 'pending', onDemand: true })
    expect(report?.id).toMatch(REPORT_ID)
    expect(after.kpi).toEqual(before.kpi)
    // The number of on-demand reports in memory has a limit.
    let more = 0
    while (requestReport('daily', 'Diario · generado a pedido')) more++
    expect(more).toBe(49)
    expect(new Set(ola1State().reports.map(r => r.id)).size).toBe(50)
    ola1State().reports.length = 0
  })

  it('has no person-level field', () => {
    expect([...findPersonFields(page())]).toEqual([])
  })
})

describe('simplePdf', () => {
  it('writes a valid one-page PDF with correct object offsets', () => {
    const bytes = simplePdf(['Reporte diario (prueba)', 'Línea con acentos: críticos · ñ', 'Emoji 😀 fuera de Latin-1'])
    const text = Buffer.from(bytes).toString('latin1')
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(text).toContain('(Reporte diario \\(prueba\\)) Tj')
    expect(text).toContain('Emoji ? fuera de Latin-1')
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n /gm)].map(m => Number(m[1]))
    expect(offsets).toHaveLength(5)
    offsets.forEach((offset, i) => expect(text.slice(offset, offset + 8)).toBe(`${i + 1} 0 obj\n`))
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(startxref, startxref + 4)).toBe('xref')
  })
})
