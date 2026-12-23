// DEVELOPMENT ONLY. Reading and writing helpers of the seed bundle (see schemas.ts).
import { z } from 'zod'
import {
  seedAuditSchema,
  seedFindingSchema,
  seedHealthSchema,
  seedIncidentSchema,
  seedInventorySchema,
  seedMaintenanceSchema,
  seedManifestSchema,
  seedObservationsSchema,
  seedOutageSchema,
  seedScopeSchema,
  seedTelemetrySchema,
} from './schemas.ts'
import { SEED_MAX_SCOPES } from './schemas.ts'
import type { SeedManifest } from './schemas.ts'

const KiB = 1024
const MiB = 1024 * 1024

/** Default limit of one NDJSON line. */
export const SEED_MAX_LINE_BYTES = 16 * KiB
/** Limit of `manifest.json`. */
export const SEED_MAX_MANIFEST_BYTES = 8 * KiB
export const SEED_MANIFEST_FILE = 'manifest.json'

export interface SeedFileSpec {
  /** Key in `manifest.counts`. */
  key: 'inventory' | 'findings' | 'observations' | 'outages' | 'telemetry' | 'incidents' | 'maintenance' | 'audit' | 'health' | 'scopes'
  name: string
  schema: z.ZodType
  /** The writer may skip an optional file. */
  optional: boolean
  /** Limit of one line. The inventory takes the 64 KiB of an I2 message. Every other file takes 16 KiB. */
  maxLineBytes: number
  /** Limit of the whole file. The reader refuses a bigger file before it reads it. */
  maxBytes: number
  /** Limit of the lines of the file, when it has one. The reader stops at this count and refuses the rest. */
  maxLines?: number
}

const spec = (key: SeedFileSpec['key'], schema: z.ZodType, maxBytes: number, optional = false, maxLineBytes = SEED_MAX_LINE_BYTES): SeedFileSpec =>
  ({ key, name: `${key}.ndjson`, schema, optional, maxLineBytes, maxBytes })

/**
 * The NDJSON files of a bundle, with the schema of each line. Reading order: the app loads `inventory` first.
 * File limits cover 60 days of 10 points (a 30-day bundle is far smaller).
 */
export const seedFiles: readonly SeedFileSpec[] = [
  spec('inventory', seedInventorySchema, 1 * MiB, false, 64 * KiB),
  spec('findings', seedFindingSchema, 32 * MiB),
  spec('observations', seedObservationsSchema, 64 * MiB),
  spec('outages', seedOutageSchema, 2 * MiB),
  spec('telemetry', seedTelemetrySchema, 16 * MiB),
  spec('incidents', seedIncidentSchema, 4 * MiB),
  spec('maintenance', seedMaintenanceSchema, 1 * MiB),
  spec('audit', seedAuditSchema, 16 * MiB),
  spec('health', seedHealthSchema, 16 * MiB, true),
  // Initial point scopes of the development users: at most `SEED_MAX_SCOPES` short lines.
  { ...spec('scopes', seedScopeSchema, 64 * KiB, true, 1 * KiB), maxLines: SEED_MAX_SCOPES },
]

export type SeedParseResult<T> =
  | { ok: true, value: T }
  | { ok: false, reason: 'empty_line' | 'too_long' | 'invalid_json' | 'invalid_record', issues: string[] }

function failure<T>(reason: 'empty_line' | 'too_long' | 'invalid_json' | 'invalid_record', issues: string[] = []): SeedParseResult<T> {
  return { ok: false, reason, issues }
}

/** Paths and messages of the first issues. Never the values, so a log line holds no data of the record. */
function describeIssues(error: z.ZodError): string[] {
  return error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
}

/** Parse and validate one NDJSON line. Never throws. */
export function parseSeedLine<S extends z.ZodType>(schema: S, line: string, maxBytes: number = SEED_MAX_LINE_BYTES): SeedParseResult<z.output<S>> {
  if (typeof line !== 'string' || line.trim() === '') return failure('empty_line')
  if (Buffer.byteLength(line, 'utf8') > maxBytes) return failure('too_long')
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    return failure('invalid_json')
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? { ok: true, value: parsed.data } : failure('invalid_record', describeIssues(parsed.error))
}

/** Validate a record and serialize it as one line (without the newline). Throws on an invalid record: it is a writer bug. */
export function seedLine<S extends z.ZodType>(schema: S, record: z.input<S>, maxBytes: number = SEED_MAX_LINE_BYTES): string {
  const parsed = schema.safeParse(record)
  if (!parsed.success) throw new RangeError(`Invalid seed record: ${describeIssues(parsed.error).join('; ')}`)
  const line = JSON.stringify(parsed.data)
  if (Buffer.byteLength(line, 'utf8') > maxBytes) throw new RangeError('Seed record is too long')
  return line
}

/** Parse `manifest.json`. Never throws. A manifest without `complete: true` parses, but `isSeedReady` is false. */
export function parseSeedManifest(textContent: string): SeedParseResult<SeedManifest> {
  if (Buffer.byteLength(textContent, 'utf8') > SEED_MAX_MANIFEST_BYTES) return failure('too_long')
  return parseSeedLine(seedManifestSchema, textContent, SEED_MAX_MANIFEST_BYTES)
}
