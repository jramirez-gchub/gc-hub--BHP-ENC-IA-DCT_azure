// Lookups in the frozen seed bundle `fixtures/seed` for the test tables. They read the raw NDJSON files at import
// time (synchronously), so a regenerated bundle changes the ids without breaking the tests.
// Only *.spec.ts files and the files of this tests folder import this module. It never reaches a build.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localParts } from '../../shared/tower-compute'

export const SEED_DIR = fileURLToPath(new URL('../../../../../../fixtures/seed', import.meta.url))

const lines = (name: string) => readFileSync(join(SEED_DIR, name), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)

export const SEED_MANIFEST = JSON.parse(readFileSync(join(SEED_DIR, 'manifest.json'), 'utf8')) as { now: string, windowDays: number, counts: Record<string, number>, points: string[] }
/** The `now` of the frozen bundle: the end of its history. */
export const SEED_NOW = Date.parse(SEED_MANIFEST.now)

interface RawFinding { findingId: string, pointId: string, severity: string, capturedAt: string, publishedAt: string | null, review: { status: string } }
const findings = lines('findings.ndjson') as unknown as RawFinding[]

/** The newest published finding that matches. Throws when the bundle has none (the bundle changed a lot). */
export function seedFindingId(where: { pointId: string, review?: string, severity?: string }): string {
  const found = findings
    .filter(f => f.pointId === where.pointId && f.publishedAt !== null && (!where.review || f.review.status === where.review) && (!where.severity || f.severity === where.severity))
    .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0]
  if (!found) throw new Error(`No seed finding for ${JSON.stringify(where)}`)
  return found.findingId
}

/** Raw seed findings (for consistency checks against the API). */
export function seedFindings(): readonly RawFinding[] {
  return findings
}

/** Local date "YYYY-MM-DD" of the day before the `now` of the bundle (its last complete daily report). */
export function seedYesterday(): string {
  const p = localParts(SEED_NOW - 86_400_000)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** "YYYY-MM" of the `now` of the bundle and of the month before. */
export function seedMonths(): { current: string, previous: string } {
  const p = localParts(SEED_NOW)
  const previous = p.month === 1 ? `${p.year - 1}-12` : `${p.year}-${String(p.month - 1).padStart(2, '0')}`
  return { current: `${p.year}-${String(p.month).padStart(2, '0')}`, previous }
}
