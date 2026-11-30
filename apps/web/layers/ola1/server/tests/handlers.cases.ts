// One row per handler file of `layers/ola1/server/api` (ADR 0014).
// `handlers.spec.ts` builds the 401, 403, 404, 400 and correct-case tests from these rows.
// A new handler without a row makes `pnpm test` fail. See apps/web/AGENTS.md section 8.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { Permission } from '#shared/auth/permissions'
import type { TestFetch, TestResponse, TestUser } from '~~/server/tests/harness'
import { EXPORT_ID, evidenceExportResponseSchema } from '../../shared/ola1'
import { ola1Store } from '../store/store'
import { releaseBody, useTestReleaseCatalog } from './release-helpers'
import { seedFindingId, seedMonths, seedYesterday } from './seed-data'

/**
 * Users of the frozen seed (test users of the development IdP), plus users that only the tests add. The test config
 * gives every point to a user without a scope in the seed (`defaultScope: 'all'`).
 */
export const USERS = {
  admin: { sub: 'admin', name: 'Ana Admin', roles: ['admin'] },
  analyst: { sub: 'analista', name: 'Andrés Analista', roles: ['analyst'] },
  viewer: { sub: 'lector', name: 'Laura Lectora', roles: ['viewer'] },
  /** Point scope P-01 and P-02: a scope change of the seed audit. */
  scopedAnalyst: { sub: 'u-analyst-03', name: 'Especialista HSS 01', roles: ['analyst'] },
  /** Point scope P-01 and P-02. The spec sets this scope in the user state before each test. */
  scopedAdmin: { sub: 'u-test-admin-scoped', name: 'Admin de prueba con alcance parcial', roles: ['admin'] },
  /** Valid session without roles: no permissions. */
  noRoles: { sub: 'u-test-no-roles', name: 'Usuario de prueba sin roles', roles: [] },
} as const satisfies Record<string, TestUser>

export const SCOPED_POINTS = ['P-01', 'P-02']

// Objects of the frozen seed. P-01 is inside the scope of the scoped users. P-03 is outside.
/** The newest pending finding of P-01. */
export const FINDING_P01_PENDING = seedFindingId({ pointId: 'P-01', review: 'pending' })
/** The newest pending finding of P-03. */
export const FINDING_P03 = seedFindingId({ pointId: 'P-03', review: 'pending' })
/** The daily report of the last complete day of the seed. */
export const REPORT = `RPT-D-${seedYesterday()}`
const MONTHS = seedMonths()
/** A tiny JPEG for the stored-file cases. Test bytes only, not an image of the site. */
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array.from({ length: 64 }, (_, i) => i), 0xFF, 0xD9])

/** Stores a verified file for a finding or a camera snapshot, as the upload endpoint does. */
export function storeTestFile(target: { findingId: string } | { cameraId: string }): string {
  const file = join(mkdtempSync(join(tmpdir(), 'ola1-test-')), 'file.jpg')
  writeFileSync(file, JPEG)
  const ds = ola1Store()
  if ('findingId' in target) ds.evidenceOf(target.findingId).stored.thumbnail = { file, at: new Date(ds.now).toISOString() }
  else ds.setSnapshot(target.cameraId, file, new Date(ds.now).toISOString())
  return file
}
const ZONE = { name: 'Z-Berma Norte', kind: 'monitoring', polygon: [[-40, 20], [-10, 22], [-8, -5], [-38, -6]], activeEventTypeIds: ['no_helmet', 'no_vest'], schedule: 'always' }
const SCHEDULE = { type: 'daily', time: '06:30', language: 'es', recipients: ['role:hss_bhp', 'role:control_tower'], publishToSharePoint: true, active: true }

export interface CaseRequest {
  params?: Record<string, string>
  query?: Record<string, string | number | boolean>
  body?: unknown
}

export interface CaseContext {
  fetch: TestFetch
  /** Sends a request to another handler, for example to prepare the state. */
  call: (as: TestUser, method: string, path: string, body?: unknown) => Promise<TestResponse>
  user: TestUser
}

export interface HandlerCase {
  /** Handler file, relative to `server/api`. */
  file: string
  /** Permission that the handler requires. The spec compares it with the handler source. */
  permission: Permission
  /** Correct case. The objects must be in P-01 or P-02, so the scoped users can run it too. */
  ok: CaseRequest & {
    /** Expected status. Default 200. */
    status?: number
    /** Prepares the state before the request. It returns the changes for the request (`{}` for none). */
    setup?: (ctx: CaseContext) => Promise<CaseRequest>
    /** Extra checks of the response. */
    check?: (res: TestResponse) => void
    /** The response never ends by itself (SSE): the spec closes it. */
    stream?: boolean
  }
  /**
   * How the handler applies the point scope:
   * - `object`: the request names an object. `outOfScope` names one outside the scope -> 404.
   * - `full`: global data or settings. A user with a partial scope gets `partialStatus`.
   * - `filtered`: the response has data of the points of the scope only.
   * - `none`: the handler does not use the point scope. `scopeNote` says why that is correct.
   */
  scope: 'object' | 'full' | 'filtered' | 'none'
  outOfScope?: CaseRequest
  partialStatus?: 403 | 404
  scopeNote?: string
  /** Invalid input -> 400. Mandatory when the handler validates input. */
  invalid?: CaseRequest
  /** Audit action that the correct case writes. Mandatory when the handler calls `audit()`. */
  audit?: string
  /**
   * False when the correct case does not write the `audit` action (the action needs a live edge or a refused case).
   * `auditNote` says which spec checks it.
   */
  auditInOk?: false
  auditNote?: string
}

/**
 * Machine endpoints: a device calls them, not a browser. No user session and no permission: a bearer
 * token, checked by the first instruction of the handler. `spec` is the file with their own tests
 * (401, 404 when the mode is off, 404 for an unknown object, 400, correct case).
 */
export interface MachineHandlerCase {
  file: string
  /** The function that the first instruction of the handler calls. */
  auth: 'requireEdgeUploader' | 'requireRelayHook'
  spec: string
}

export const MACHINE_HANDLER_CASES: MachineHandlerCase[] = [
  { file: 'edge/v1/evidence/[findingId]/[kind].put.ts', auth: 'requireEdgeUploader', spec: 'edge-upload.spec.ts' },
  { file: 'edge/v1/releases/[releaseId]/artifacts/[name].get.ts', auth: 'requireEdgeUploader', spec: 'edge-release.spec.ts' },
  { file: 'edge/v1/relay/auth.post.ts', auth: 'requireRelayHook', spec: 'edge-video.spec.ts' },
  { file: 'edge/v1/snapshots/[requestId].put.ts', auth: 'requireEdgeUploader', spec: 'edge-video.spec.ts' },
]

const json = (res: TestResponse) => res.json as Record<string, unknown>

export const HANDLER_CASES: HandlerCase[] = [
  // ---------------------------------------------------------------- P1 summary, P2 findings
  {
    file: 'ola1/summary.get.ts',
    permission: 'ola1:read',
    ok: { query: { period: '7d' } },
    scope: 'filtered',
    invalid: { query: { period: 'siempre' } },
  },
  {
    file: 'ola1/findings/index.get.ts',
    permission: 'ola1:read',
    ok: { query: { period: '30d', pageSize: 5 }, check: res => expect(Array.isArray(json(res).items)).toBe(true) },
    scope: 'filtered',
    invalid: { query: { pageSize: 101 } },
  },
  {
    file: 'ola1/findings/[id]/index.get.ts',
    permission: 'ola1:read',
    ok: { params: { id: FINDING_P01_PENDING }, check: res => expect(json(res).id).toBe(FINDING_P01_PENDING) },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03 } },
    invalid: { params: { id: 'H-00001' } },
  },
  {
    file: 'ola1/findings/[id]/evidence/[kind].get.ts',
    permission: 'ola1:read',
    ok: {
      params: { id: FINDING_P01_PENDING, kind: 'image' },
      setup: async () => {
        storeTestFile({ findingId: FINDING_P01_PENDING })
        return {}
      },
      check: (res) => {
        expect(res.headers.get('content-type')).toBe('image/jpeg')
        expect(res.headers.get('cache-control')).toBe('private, no-store')
        expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      },
    },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03, kind: 'image' } },
    invalid: { params: { id: FINDING_P01_PENDING, kind: 'raw' } },
    audit: 'evidence_view_image',
  },
  {
    file: 'ola1/findings/[id]/evidence/[kind]/status.get.ts',
    permission: 'ola1:read',
    ok: {
      params: { id: FINDING_P01_PENDING, kind: 'image' },
      setup: async () => {
        storeTestFile({ findingId: FINDING_P01_PENDING })
        return {}
      },
      check: res => expect(json(res)).toMatchObject({ state: 'ready', url: `/api/ola1/findings/${FINDING_P01_PENDING}/evidence/image` }),
    },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03, kind: 'image' } },
    invalid: { params: { id: FINDING_P01_PENDING, kind: 'raw' } },
    audit: 'evidence_request',
    auditInOk: false,
    auditNote: 'Only a new evidence.fetch command writes it: edge-evidence.spec.ts checks it with a fake edge.',
  },
  {
    file: 'ola1/findings/[id]/decision.post.ts',
    permission: 'ola1-findings:review',
    ok: {
      params: { id: FINDING_P01_PENDING },
      body: { decision: 'confirm' },
      check: res => expect((json(res).review as { status: string }).status).toBe('confirmed'),
    },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03 }, body: { decision: 'confirm' } },
    // A dismissal needs a reason of the closed list.
    invalid: { params: { id: FINDING_P01_PENDING }, body: { decision: 'dismiss' } },
    audit: 'finding_confirmed',
  },
  {
    file: 'ola1/findings/[id]/notes.post.ts',
    permission: 'ola1-findings:review',
    ok: { params: { id: FINDING_P01_PENDING }, body: { note: 'Nota de prueba.' } },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03 }, body: { note: 'Nota de prueba.' } },
    invalid: { params: { id: FINDING_P01_PENDING }, body: { note: '' } },
    audit: 'finding_note',
  },
  {
    file: 'ola1/findings/[id]/export.post.ts',
    permission: 'ola1-evidence:export',
    ok: {
      params: { id: FINDING_P01_PENDING },
      body: { reason: 'Motivo de prueba.' },
      // ADR 0021: the answer has the export id for the watermark and the role of the user, never the name.
      check: res => expect(evidenceExportResponseSchema.parse(res.json)).toMatchObject({ exportId: expect.stringMatching(EXPORT_ID), findingId: FINDING_P01_PENDING }),
    },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03 }, body: { reason: 'Motivo de prueba.' } },
    // PR-5: an export needs a reason.
    invalid: { params: { id: FINDING_P01_PENDING }, body: {} },
    audit: 'evidence_export',
  },
  {
    file: 'ola1/findings/[id]/preserve.post.ts',
    permission: 'ola1-evidence:preserve',
    ok: { params: { id: FINDING_P01_PENDING }, body: { reason: 'incident' }, check: res => expect(json(res).preserved).toBe(true) },
    scope: 'object',
    outOfScope: { params: { id: FINDING_P03 }, body: { reason: 'incident' } },
    invalid: { params: { id: FINDING_P01_PENDING }, body: { reason: 'porque sí' } },
    audit: 'evidence_preserve',
  },
  // ---------------------------------------------------------------- P3 spatial
  {
    file: 'ola1/spatial.get.ts',
    permission: 'ola1:read',
    ok: { query: { pointId: 'P-01' }, check: res => expect(json(res).pointId).toBe('P-01') },
    scope: 'object',
    outOfScope: { query: { pointId: 'P-03' } },
    invalid: { query: {} },
  },
  // ---------------------------------------------------------------- P4 fleet, P5 point and cameras
  {
    file: 'ola1/points/index.get.ts',
    permission: 'ola1:read',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/points/export.post.ts',
    permission: 'ola1:read',
    ok: { check: res => expect(res.headers.get('content-type')).toContain('text/csv') },
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
    audit: 'fleet_export',
  },
  {
    file: 'ola1/points/[id]/index.get.ts',
    permission: 'ola1:read',
    ok: { params: { id: 'P-01' }, check: res => expect(json(res).id).toBe('P-01') },
    scope: 'object',
    outOfScope: { params: { id: 'P-03' } },
    invalid: { params: { id: 'punto-1' } },
  },
  {
    file: 'ola1/points/[id]/telemetry.get.ts',
    permission: 'ola1:read',
    ok: { params: { id: 'P-01' }, query: { hours: 24 } },
    scope: 'object',
    outOfScope: { params: { id: 'P-03' } },
    invalid: { params: { id: 'P-01' }, query: { hours: 25 } },
  },
  {
    file: 'ola1/maintenance.get.ts',
    permission: 'ola1:read',
    ok: {},
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/incidents/index.get.ts',
    permission: 'ola1:read',
    ok: { check: res => expect(json(res)).toMatchObject({ page: 1, pageSize: 100 }) },
    scope: 'filtered',
    invalid: { query: { pageSize: 101 } },
  },
  {
    file: 'ola1/incidents/index.post.ts',
    permission: 'ola1-incidents:write',
    ok: { status: 201, body: { pointId: 'P-01', component: 'link', description: 'Incidente de prueba del enlace.' } },
    scope: 'object',
    outOfScope: { body: { pointId: 'P-03', component: 'link', description: 'Incidente de prueba del enlace.' } },
    invalid: { body: { pointId: 'P-01', component: 'link', description: 'corto' } },
    audit: 'incident_create',
  },
  {
    file: 'ola1/cameras/[id]/snapshot.get.ts',
    permission: 'ola1:read',
    ok: {
      params: { id: 'P-01-PAN-1' },
      setup: async () => {
        storeTestFile({ cameraId: 'P-01-PAN-1' })
        return {}
      },
      check: res => expect(res.headers.get('content-type')).toBe('image/jpeg'),
    },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PAN-1' } },
    invalid: { params: { id: 'camara' } },
  },
  {
    file: 'ola1/cameras/[id]/live-session.post.ts',
    permission: 'ola1-cameras:live',
    // Without the live ingestion there is no live video: 503. edge-video.spec.ts has the cases with a fake edge and relay.
    ok: { status: 503, params: { id: 'P-01-PTZ-1' } },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' } },
    invalid: { params: { id: 'camara' } },
    audit: 'live_session_start',
    auditInOk: false,
    auditNote: 'The session needs a live edge: edge-video.spec.ts checks the audit entry.',
  },
  {
    file: 'ola1/cameras/[id]/live-session.delete.ts',
    permission: 'ola1-cameras:live',
    // Nothing to close (no live ingestion, so no session): 204 and no audit entry (D-TC-01).
    ok: { status: 204, params: { id: 'P-01-PTZ-1' } },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' } },
    invalid: { params: { id: 'camara' } },
    audit: 'live_session_end',
    auditInOk: false,
    auditNote: 'Only a real close writes it: edge-video.spec.ts closes a session with a fake edge, and handlers.spec.ts checks that a call without a session writes nothing.',
  },
  {
    file: 'ola1/cameras/[id]/live/whep.post.ts',
    permission: 'ola1-cameras:live',
    ok: {
      // Without the live ingestion there is no live session: an unknown session answers 404 here.
      // `edge-video.spec.ts` has the cases with a fake edge and relay (201, 409, 415, 504, other user, expiry).
      status: 404,
      params: { id: 'P-01-PTZ-1' },
      query: { session: '00000000-0000-4000-8000-000000000001' },
    },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' }, query: { session: '00000000-0000-4000-8000-000000000000' } },
    invalid: { params: { id: 'P-01-PTZ-1' }, query: { session: 'abc' } },
  },
  {
    file: 'ola1/cameras/[id]/ptz/lock.post.ts',
    permission: 'ola1-cameras:ptz',
    ok: { params: { id: 'P-01-PTZ-1' } },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' } },
    invalid: { params: { id: 'camara' } },
    audit: 'ptz_lock',
  },
  {
    file: 'ola1/cameras/[id]/ptz/lock.delete.ts',
    permission: 'ola1-cameras:ptz',
    ok: {
      params: { id: 'P-01-PTZ-1' },
      setup: async ({ call, user }) => {
        await call(user, 'POST', '/api/ola1/cameras/P-01-PTZ-1/ptz/lock')
        return {}
      },
    },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' } },
    invalid: { params: { id: 'camara' } },
    audit: 'ptz_release',
  },
  {
    file: 'ola1/cameras/[id]/ptz/command.post.ts',
    permission: 'ola1-cameras:ptz',
    ok: {
      // Without the live ingestion the camera cannot move: 503 after the lock check. edge-video.spec.ts moves it.
      status: 503,
      params: { id: 'P-01-PTZ-1' },
      body: { action: 'move', panDelta: 10 },
      setup: async ({ call, user }) => {
        await call(user, 'POST', '/api/ola1/cameras/P-01-PTZ-1/ptz/lock')
        return {}
      },
    },
    scope: 'object',
    outOfScope: { params: { id: 'P-03-PTZ-1' }, body: { action: 'home' } },
    invalid: { params: { id: 'P-01-PTZ-1' }, body: { action: 'move', panDelta: 400 } },
    audit: 'ptz_move',
    auditInOk: false,
    auditNote: 'The refused move writes `ptz_move` with result denied; edge-video.spec.ts checks the accepted move.',
  },
  // ---------------------------------------------------------------- P6 compliance
  {
    file: 'ola1/analytics/compliance/index.get.ts',
    permission: 'ola1:read',
    ok: { query: { period: '7d' } },
    scope: 'filtered',
    invalid: { query: { condition: 'niebla_rosa' } },
  },
  {
    file: 'ola1/analytics/compliance/export.post.ts',
    permission: 'ola1:read',
    ok: { query: { period: '7d' }, check: res => expect(res.headers.get('content-type')).toContain('text/csv') },
    scope: 'filtered',
    invalid: { query: { period: 'siempre' } },
    audit: 'compliance_export',
  },
  // ---------------------------------------------------------------- P7 contract KPI
  {
    file: 'ola1/kpis/index.get.ts',
    permission: 'ola1:read',
    ok: { query: { month: MONTHS.previous }, check: res => expect(json(res).month).toBe(MONTHS.previous) },
    scope: 'full',
    partialStatus: 404,
    invalid: { query: { month: '2027-13' } },
  },
  {
    file: 'ola1/kpis/export.post.ts',
    permission: 'ola1:read',
    ok: { query: { month: MONTHS.current }, check: res => expect(json(res).format).toBe('gchub.ola1.kpi-package/1') },
    scope: 'full',
    partialStatus: 404,
    invalid: { query: { month: 'febrero' } },
    audit: 'kpi_export',
  },
  // ---------------------------------------------------------------- P8 reports
  {
    file: 'ola1/reports/index.get.ts',
    permission: 'ola1-reports:read',
    ok: { query: { type: 'daily' }, check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    // The list is the delivery calendar. One more test checks that a partial scope gets no report content.
    scope: 'filtered',
    invalid: { query: { type: 'anual' } },
  },
  {
    file: 'ola1/reports/[id]/index.get.ts',
    permission: 'ola1-reports:read',
    ok: { params: { id: REPORT }, check: res => expect(json(res).id).toBe(REPORT) },
    scope: 'full',
    partialStatus: 404,
    invalid: { params: { id: 'reporte 1' } },
    audit: 'report_view',
  },
  {
    file: 'ola1/reports/[id]/download.get.ts',
    permission: 'ola1-reports:read',
    ok: {
      params: { id: REPORT },
      query: { format: 'pdf' },
      check: (res) => {
        expect(res.headers.get('content-type')).toBe('application/pdf')
        expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${REPORT}.pdf"`)
        expect(res.text.startsWith('%PDF-1.4')).toBe(true)
        expect(res.text.trimEnd().endsWith('%%EOF')).toBe(true)
      },
    },
    scope: 'full',
    partialStatus: 404,
    invalid: { params: { id: REPORT }, query: { format: 'docx' } },
    audit: 'report_download',
  },
  {
    file: 'ola1/reports/generate.post.ts',
    permission: 'ola1-reports:schedule',
    ok: { status: 202, body: { type: 'weekly' }, check: res => expect(json(res).reportId).toBeTruthy() },
    scope: 'full',
    partialStatus: 403,
    invalid: { body: { type: 'anual' } },
    audit: 'report_generate',
  },
  {
    file: 'ola1/report-schedules/index.get.ts',
    permission: 'ola1-reports:read',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    invalid: { query: { x: '1' } },
    scope: 'none',
    scopeNote: 'The schedules are settings by report type. They have no data of a point.',
  },
  {
    file: 'ola1/report-schedules/index.put.ts',
    permission: 'ola1-reports:schedule',
    ok: { body: SCHEDULE },
    scope: 'full',
    partialStatus: 403,
    // PR-1: recipients are profiles of a closed list, never the name of a person.
    invalid: { body: { ...SCHEDULE, recipients: ['Juan Pérez'] } },
    audit: 'report_schedule_update',
  },
  // ---------------------------------------------------------------- P9 configuration
  {
    file: 'ola1/zones/index.get.ts',
    permission: 'ola1:read',
    ok: { query: { pointId: 'P-02' }, check: res => expect(json(res).pointId).toBe('P-02') },
    scope: 'object',
    outOfScope: { query: { pointId: 'P-03' } },
    invalid: { query: { pointId: 'P-2' } },
  },
  {
    file: 'ola1/zones/versions.get.ts',
    permission: 'ola1:read',
    ok: { query: { pointId: 'P-02' } },
    scope: 'object',
    outOfScope: { query: { pointId: 'P-03' } },
    invalid: { query: {} },
  },
  {
    file: 'ola1/zones/index.post.ts',
    permission: 'ola1-config:write',
    ok: { status: 201, body: { ...ZONE, pointId: 'P-02' } },
    scope: 'object',
    outOfScope: { body: { ...ZONE, pointId: 'P-03' } },
    invalid: { body: { ...ZONE, pointId: 'P-02', polygon: [[0, 0], [1, 1]] } },
    audit: 'zone_draft_save',
  },
  {
    file: 'ola1/zones/[id].put.ts',
    permission: 'ola1-config:write',
    ok: { params: { id: 'Z-P02-BER' }, body: ZONE, check: res => expect(json(res).draft).toBeTruthy() },
    scope: 'object',
    outOfScope: { params: { id: 'Z-P03-ACO' }, body: ZONE },
    invalid: { params: { id: 'Z-P02-BER' }, body: { ...ZONE, kind: 'private' } },
    audit: 'zone_draft_save',
  },
  {
    file: 'ola1/zones/[id].delete.ts',
    permission: 'ola1-config:write',
    ok: { params: { id: 'Z-P02-BER' } },
    scope: 'object',
    outOfScope: { params: { id: 'Z-P03-ACO' } },
    invalid: { params: { id: 'zona' } },
    audit: 'zone_draft_save',
  },
  {
    file: 'ola1/zones/publish.post.ts',
    permission: 'ola1-config:write',
    ok: {
      body: { pointId: 'P-02', reason: 'Publicación de prueba.' },
      setup: async ({ call }) => {
        await call(USERS.admin, 'PUT', '/api/ola1/zones/Z-P02-BER', ZONE)
        return {}
      },
    },
    scope: 'object',
    outOfScope: { body: { pointId: 'P-03', reason: 'Publicación de prueba.' } },
    // PR-5: a publication needs a reason.
    invalid: { body: { pointId: 'P-02' } },
    audit: 'zone_publish',
  },
  {
    file: 'ola1/zones/discard.post.ts',
    permission: 'ola1-config:write',
    ok: {
      body: { pointId: 'P-02' },
      setup: async ({ call }) => {
        await call(USERS.admin, 'PUT', '/api/ola1/zones/Z-P02-BER', ZONE)
        return {}
      },
      check: res => expect(json(res).draft).toBeFalsy(),
    },
    scope: 'object',
    outOfScope: { body: { pointId: 'P-03' } },
    invalid: { body: {} },
    audit: 'zone_draft_discard',
  },
  {
    file: 'ola1/zones/restore.post.ts',
    permission: 'ola1-config:write',
    ok: {
      setup: async ({ call }) => {
        // A version is restorable when the server has its zones: publish once, then restore the version before.
        const before = await call(USERS.admin, 'GET', '/api/ola1/zones?pointId=P-02')
        await call(USERS.admin, 'PUT', '/api/ola1/zones/Z-P02-BER', ZONE)
        await call(USERS.admin, 'POST', '/api/ola1/zones/publish', { pointId: 'P-02', reason: 'Publicación de prueba.' })
        return { body: { pointId: 'P-02', version: (before.json as { publishedVersion: number }).publishedVersion } }
      },
    },
    scope: 'object',
    outOfScope: { body: { pointId: 'P-03', version: 1 } },
    invalid: { body: { pointId: 'P-02', version: -1 } },
    audit: 'zone_restore',
  },
  // ---------------------------------------------------------------- P9 versions of the edge (ADR 0028)
  {
    file: 'ola1/releases/index.get.ts',
    permission: 'ola1:read',
    ok: { check: res => expect(Array.isArray(json(res).items)).toBe(true) },
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/releases/publish.post.ts',
    permission: 'ola1-config:write',
    ok: {
      body: releaseBody(['P-02']),
      setup: async () => {
        useTestReleaseCatalog()
        return {}
      },
      check: res => expect((json(res).items as { pointId: string, latest: { status: string } | null }[]).find(p => p.pointId === 'P-02')?.latest?.status).toBe('pending_delivery'),
    },
    scope: 'object',
    outOfScope: { body: releaseBody(['P-03']) },
    // PR-5: a publication needs a reason.
    invalid: { body: releaseBody(['P-02'], { reason: undefined }) },
    audit: 'release_publish',
  },
  {
    file: 'ola1/event-rules/index.get.ts',
    permission: 'ola1:read',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    scope: 'none',
    scopeNote: 'The event rules are the same for every point. They have no data of a point.',
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/event-rules/index.put.ts',
    permission: 'ola1-config:write',
    ok: { body: { id: 'no_helmet', severity: 'critical', minConfidence: 0.85, active: true } },
    scope: 'full',
    partialStatus: 403,
    invalid: { body: { id: 'no_helmet', severity: 'critical', minConfidence: 0.2, active: true } },
    audit: 'event_rule_update',
  },
  {
    file: 'ola1/event-rules/index.post.ts',
    permission: 'ola1-config:write',
    ok: { status: 201, body: { label: 'Sin arnés en altura', severity: 'critical', rule: 'Persona sin arnés sobre 1,8 m de altura' } },
    scope: 'full',
    partialStatus: 403,
    invalid: { body: { label: '<b>x</b>', severity: 'critical', rule: 'Regla de prueba larga' } },
    audit: 'event_rule_create',
  },
  {
    file: 'ola1/models.get.ts',
    permission: 'ola1:read',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/users/index.get.ts',
    permission: 'ola1-users:admin',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    scope: 'full',
    partialStatus: 403,
    invalid: { query: { extra: 1 } },
  },
  {
    file: 'ola1/users/[sub]/scope.put.ts',
    permission: 'ola1-users:admin',
    ok: { params: { sub: 'analista' }, body: { pointScope: ['P-01'] } },
    scope: 'full',
    partialStatus: 403,
    invalid: { params: { sub: 'analista' }, body: { pointScope: 'none' } },
    audit: 'user_scope_update',
  },
  {
    file: 'ola1/audit/index.get.ts',
    permission: 'ola1-audit:read',
    ok: { check: res => expect((json(res).items as unknown[]).length).toBeGreaterThan(0) },
    scope: 'full',
    partialStatus: 403,
    // An unknown action is not an empty filter (D-TB-02 campaign, observation of TA).
    invalid: { query: { action: 'bogus' } },
    audit: 'audit_view',
  },
  {
    file: 'ola1/audit/export.post.ts',
    permission: 'ola1-audit:read',
    ok: { query: { result: 'ok' }, check: res => expect(res.headers.get('content-type')).toContain('text/csv') },
    scope: 'full',
    partialStatus: 403,
    invalid: { query: { action: 'DROP TABLE' } },
    audit: 'audit_export',
  },
  // ---------------------------------------------------------------- live events (SSE)
  {
    file: 'ola1/stream.get.ts',
    permission: 'ola1:read',
    ok: { stream: true, check: res => expect(res.headers.get('content-type')).toContain('text/event-stream') },
    scope: 'filtered',
    invalid: { query: { extra: 1 } },
  },
]
