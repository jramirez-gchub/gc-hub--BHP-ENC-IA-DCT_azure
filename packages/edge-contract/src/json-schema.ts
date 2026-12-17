// Builds one JSON Schema document of the current I2 contract, for non-TypeScript edges (Python).
// The document is generated from the Zod schemas. Do not edit `schema/edge-contract.schema.json` by hand.
import { z } from 'zod'
import { CONTRACT_REVISION, CONTRACT_VERSION } from './version.ts'
import {
  cfgAckSchema,
  releaseConfigSchema,
  updateStatusSchema,
  configApplyRequestSchema,
  configApplyResponseSchema,
  evidenceFetchRequestSchema,
  evidenceFetchResponseSchema,
  evidenceManifestSchema,
  findingSchema,
  healthSchema,
  liveStartRequestSchema,
  liveStartResponseSchema,
  liveStopRequestSchema,
  liveStopResponseSchema,
  mlacRequestSchema,
  mlacResponseSchema,
  ptzRequestSchema,
  ptzResponseSchema,
  rulesConfigSchema,
  snapshotRequestSchema,
  snapshotResponseSchema,
  stateMessageSchema,
  telemetrySchema,
  zonesConfigSchema,
} from './messages.ts'
import { inventorySchema, observationsSchema } from './inventory.ts'

/** Edge to cloud messages and cloud to edge configuration. These are the `data` of the CloudEvent. */
export const JSON_SCHEMA_MESSAGES = {
  state: stateMessageSchema,
  inventory: inventorySchema,
  observations: observationsSchema,
  finding: findingSchema,
  evidenceManifest: evidenceManifestSchema,
  health: healthSchema,
  telemetry: telemetrySchema,
  zonesConfig: zonesConfigSchema,
  rulesConfig: rulesConfigSchema,
  cfgAck: cfgAckSchema,
  releaseConfig: releaseConfigSchema,
  updateStatus: updateStatusSchema,
} as const

/** Cloud to edge commands (`data` of the request event). */
export const JSON_SCHEMA_COMMANDS = {
  'ptz': ptzRequestSchema,
  'live.start': liveStartRequestSchema,
  'live.stop': liveStopRequestSchema,
  'snapshot': snapshotRequestSchema,
  'config.apply': configApplyRequestSchema,
  'evidence.fetch': evidenceFetchRequestSchema,
  'mlac': mlacRequestSchema,
} as const

/** Edge to cloud command responses (`data` of the response event). */
export const JSON_SCHEMA_RESPONSES = {
  'ptz': ptzResponseSchema,
  'live.start': liveStartResponseSchema,
  'live.stop': liveStopResponseSchema,
  'snapshot': snapshotResponseSchema,
  'config.apply': configApplyResponseSchema,
  'evidence.fetch': evidenceFetchResponseSchema,
  'mlac': mlacResponseSchema,
} as const

export const JSON_SCHEMA_COMMENT
  = 'Generated from the Zod schemas of @gchub/edge-contract (do not edit by hand). '
    + 'Zod refine and superRefine rules are NOT in this document: cross-field checks '
    + '(for example min <= max, duplicate ids, status/errorCode/result coherence in responses, '
    + 'observation count limits, zone and camera ownership in inventory) exist only in TypeScript. '
    + 'See packages/edge-contract/README.md and the superRefine blocks of src/messages.ts and src/inventory.ts. '
    + 'Generated with io: input and unrepresentable: any, so schemas that JSON Schema cannot express become {}. '
    + 'Seed schemas (src/seed) and the CloudEvents envelope are not included.'

type JsonSchema = Record<string, unknown>

function convert(schema: z.ZodType): JsonSchema {
  // `io: 'input'` describes what a sender writes. `unrepresentable: 'any'` turns schemas that
  // JSON Schema cannot express into `{}` instead of throwing.
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as JsonSchema
}

function convertAll(group: Record<string, z.ZodType>): Record<string, JsonSchema> {
  return Object.fromEntries(Object.entries(group).map(([name, schema]) => [name, convert(schema)]))
}

export function buildContractJsonSchema() {
  return {
    $comment: JSON_SCHEMA_COMMENT,
    contractVersion: CONTRACT_VERSION,
    contractRevision: CONTRACT_REVISION,
    messages: convertAll(JSON_SCHEMA_MESSAGES),
    commands: convertAll(JSON_SCHEMA_COMMANDS),
    responses: convertAll(JSON_SCHEMA_RESPONSES),
  }
}
