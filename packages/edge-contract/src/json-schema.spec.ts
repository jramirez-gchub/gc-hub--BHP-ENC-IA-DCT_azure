import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  buildContractJsonSchema,
  JSON_SCHEMA_COMMANDS,
  JSON_SCHEMA_MESSAGES,
  JSON_SCHEMA_RESPONSES,
} from './json-schema.ts'
import { CONTRACT_REVISION, CONTRACT_VERSION } from './version.ts'
import * as s from './testing/samples.ts'

const doc = buildContractJsonSchema()
const SNAPSHOT_PATH = '../schema/edge-contract.schema.json'

describe('JSON Schema of the contract', () => {
  it('matches the committed file (parity with the Zod schemas)', async () => {
    // Regenerate with: pnpm --filter @gchub/edge-contract exec vitest run src/json-schema.spec.ts -u
    await expect(`${JSON.stringify(doc, null, 2)}\n`).toMatchFileSnapshot(SNAPSHOT_PATH)
  })

  it('carries the contract version and revision', () => {
    expect(doc.contractVersion).toBe(CONTRACT_VERSION)
    expect(doc.contractRevision).toBe(CONTRACT_REVISION)
    expect(doc.$comment).toContain('superRefine')
  })

  it('covers every message, command and response', () => {
    expect(Object.keys(doc.messages)).toEqual(Object.keys(JSON_SCHEMA_MESSAGES))
    expect(Object.keys(doc.commands)).toEqual(Object.keys(JSON_SCHEMA_COMMANDS))
    expect(Object.keys(doc.responses)).toEqual(Object.keys(JSON_SCHEMA_RESPONSES))
    expect(Object.keys(doc.commands)).toHaveLength(6)
  })

  // `name` is the only legitimate match. It is the display name of a point, camera, zone, preset or plan
  // element (inventory), or of the application user in `issuedBy` (commands). It is never a worker.
  const ALLOWED_KEYS = new Set(['name'])
  const PRIVACY = /person|face|track|worker|name|rut/i

  /** Collects every property key of a JSON Schema, at any depth. */
  function propertyKeys(node: unknown, found: Set<string> = new Set()): Set<string> {
    if (Array.isArray(node)) {
      for (const item of node) propertyKeys(item, found)
    } else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'properties' && value && typeof value === 'object') {
          for (const name of Object.keys(value)) found.add(name)
        }
        propertyKeys(value, found)
      }
    }
    return found
  }

  it('has no property that identifies a person', () => {
    const offenders = [...propertyKeys(doc)].filter(k => PRIVACY.test(k) && !ALLOWED_KEYS.has(k))
    expect(offenders).toEqual([])
  })

  it('does not allow undeclared properties in a message', () => {
    for (const schema of Object.values(doc.messages)) {
      const object = (schema as { type?: string, additionalProperties?: unknown })
      if (object.type === 'object') expect(object.additionalProperties).toBe(false)
    }
  })
})

// Sample of each schema. A full JSON Schema validator is not a dependency of this package
// (ADR: no new dependency). The Python side validates with the `jsonschema` library.
// Here: the sample parses with Zod, the JSON Schema has the definition, and the top-level
// `required` and `additionalProperties` rules of the JSON Schema accept the sample.
const CASES: Array<[group: 'messages' | 'commands' | 'responses', name: string, schema: z.ZodType, sample: unknown]> = [
  ['messages', 'state', JSON_SCHEMA_MESSAGES.state, s.stateSample],
  ['messages', 'state', JSON_SCHEMA_MESSAGES.state, s.willSample],
  ['messages', 'inventory', JSON_SCHEMA_MESSAGES.inventory, s.inventorySample],
  ['messages', 'observations', JSON_SCHEMA_MESSAGES.observations, s.observationsSample],
  ['messages', 'finding', JSON_SCHEMA_MESSAGES.finding, s.findingSample],
  ['messages', 'finding', JSON_SCHEMA_MESSAGES.finding, s.findingV2Sample],
  ['messages', 'evidenceManifest', JSON_SCHEMA_MESSAGES.evidenceManifest, s.evidenceSample],
  ['messages', 'health', JSON_SCHEMA_MESSAGES.health, s.healthSample],
  ['messages', 'telemetry', JSON_SCHEMA_MESSAGES.telemetry, s.telemetrySample],
  ['messages', 'zonesConfig', JSON_SCHEMA_MESSAGES.zonesConfig, s.zonesSample],
  ['messages', 'rulesConfig', JSON_SCHEMA_MESSAGES.rulesConfig, s.rulesSample],
  ['messages', 'cfgAck', JSON_SCHEMA_MESSAGES.cfgAck, s.cfgAckSample],
  ['messages', 'releaseConfig', JSON_SCHEMA_MESSAGES.releaseConfig, s.releaseSample],
  ['messages', 'updateStatus', JSON_SCHEMA_MESSAGES.updateStatus, s.updateSample],
  ['commands', 'ptz', JSON_SCHEMA_COMMANDS.ptz, s.ptzSample],
  ['commands', 'live.start', JSON_SCHEMA_COMMANDS['live.start'], s.liveStartSample],
  ['commands', 'live.stop', JSON_SCHEMA_COMMANDS['live.stop'], s.liveStopSample],
  ['commands', 'snapshot', JSON_SCHEMA_COMMANDS.snapshot, s.snapshotSample],
  ['commands', 'config.apply', JSON_SCHEMA_COMMANDS['config.apply'], s.configApplySample],
  ['commands', 'evidence.fetch', JSON_SCHEMA_COMMANDS['evidence.fetch'], s.evidenceFetchSample],
  ['responses', 'ptz', JSON_SCHEMA_RESPONSES.ptz, s.ptzResponseSample],
  ['responses', 'live.start', JSON_SCHEMA_RESPONSES['live.start'], s.liveStartResponseSample],
  ['responses', 'live.stop', JSON_SCHEMA_RESPONSES['live.stop'], s.liveStopResponseSample],
  ['responses', 'snapshot', JSON_SCHEMA_RESPONSES.snapshot, s.snapshotResponseSample],
  ['responses', 'config.apply', JSON_SCHEMA_RESPONSES['config.apply'], s.configApplyResponseSample],
  ['responses', 'evidence.fetch', JSON_SCHEMA_RESPONSES['evidence.fetch'], s.evidenceFetchResponseSample],
]

interface ObjectSchema { type?: string, required?: string[], properties?: Record<string, unknown>, additionalProperties?: unknown, anyOf?: ObjectSchema[], oneOf?: ObjectSchema[] }

/** True if the sample passes the top-level object rules of a JSON Schema (or of one branch of a union). */
function passesTopLevel(schema: ObjectSchema, sample: Record<string, unknown>): boolean {
  const branches = schema.anyOf ?? schema.oneOf
  if (branches) return branches.some(b => passesTopLevel(b, sample))
  if (schema.type !== 'object') return true
  const props = schema.properties ?? {}
  const keysKnown = schema.additionalProperties !== false || Object.keys(sample).every(k => k in props)
  const required = (schema.required ?? []).every(k => k in sample)
  return keysKnown && required
}

describe('samples against the JSON Schema', () => {
  it.each(CASES.map(([g, n, schema, sample], i) => [`${g}.${n} #${i}`, g, n, schema, sample] as const))(
    '%s',
    (_label, group, name, schema, sample) => {
      expect(schema.safeParse(sample).success).toBe(true)
      const definition = doc[group][name as keyof (typeof doc)[typeof group]] as ObjectSchema | undefined
      expect(definition).toBeDefined()
      expect(Object.keys(definition!).length).toBeGreaterThan(0)
      expect(passesTopLevel(definition!, sample as Record<string, unknown>)).toBe(true)
    },
  )
})
