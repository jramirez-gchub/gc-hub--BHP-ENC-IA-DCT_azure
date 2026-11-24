// Minimal valid rows for the integration tests. Simulated data only (AGENTS.md 11.4): no real person, no real place.
import { randomUUID } from 'node:crypto'
import type { NewAuditEntry, NewEvidenceExport, NewFinding, NewPoint, NewZone } from '../schema'

export const AT = '2026-11-20T12:34:56.789Z'

export function pointRow(pointId = 'P-01', fields: Partial<NewPoint> = {}): NewPoint {
  return {
    point_id: pointId,
    name: `Punto ${pointId}`,
    front: 'Frente simulado',
    activation: 'operating',
    activated_at: AT,
    lat: -24.27,
    lon: -69.07,
    software_version: '1.0.0',
    model_version: 'm-1',
    rules_version: 'r-1',
    zones_version: 1,
    inventory_doc: '{"pointId":"P-01"}',
    received_at: AT,
    source: 'seed',
    ...fields,
  }
}

export function zoneRow(zoneId = 'Z-P01-ACC', pointId = 'P-01', fields: Partial<NewZone> = {}): NewZone {
  return {
    zone_id: zoneId,
    point_id: pointId,
    name: 'Acceso',
    kind: 'monitoring',
    polygon: '[[0,0],[10,0],[10,10]]',
    camera_ids: '["P-01-PTZ-1"]',
    active_event_type_ids: '["no_helmet"]',
    published_version: 1,
    in_inventory: true,
    source: 'seed',
    ...fields,
  }
}

export function findingRow(code: string, fields: Partial<NewFinding> = {}): NewFinding {
  return {
    finding_id: randomUUID(),
    code,
    event_type_id: 'no_helmet',
    severity: 'critical',
    point_id: 'P-01',
    zone_id: 'Z-P01-ACC',
    camera_id: 'P-01-PTZ-1',
    captured_at: AT,
    detected_at: AT,
    published_at: AT,
    latency_seconds: 3,
    published_on_time: true,
    queued_locally: false,
    shift: 'day',
    local_date: '2026-11-20',
    condition: 'normal',
    confidence: 0.91,
    model_version: 'm-1',
    rules_version: 'r-1',
    location_x: 1.5,
    location_y: 2.5,
    location_lat: -24.27,
    location_lon: -69.07,
    location_estimated: false,
    group_size: 1,
    clip_seconds: 10,
    evidence_complete: true,
    boxes: '[]',
    source: 'live',
    ...fields,
  }
}

export function auditRow(fields: Partial<NewAuditEntry> = {}): NewAuditEntry {
  return {
    audit_id: randomUUID(),
    at: AT,
    action: 'evidence_export',
    user_sub: 'sim-admin',
    user_name: 'Usuario Simulado',
    user_initials: 'US',
    role: 'admin',
    result: 'ok',
    source: 'user',
    ...fields,
  }
}

export function exportRow(findingId: string, auditId: string, sequence: number): NewEvidenceExport {
  return {
    export_id: `EXP-2026-${String(sequence).padStart(6, '0')}`,
    local_year: 2026,
    sequence,
    finding_id: findingId,
    exported_at: AT,
    by_sub: 'sim-admin',
    by_name: 'Usuario Simulado',
    by_initials: 'US',
    exporter_role: 'Administrador',
    reason: 'Investigación simulada',
    verification_code: 'ABCDEF123456',
    audit_id: auditId,
    source: 'user',
  }
}
