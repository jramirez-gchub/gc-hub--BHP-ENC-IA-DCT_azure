/**
 * Desired configuration of the edge (Fase 6, applied to the world since Fase 10): the retained `cfg/zones` and
 * `cfg/rules` messages of its point. The edge validates each message with the contract, asks the point to apply it
 * (zones to the world, rules to the detector), stores the version on disk and answers on `cfg/ack`.
 * The cloud is the source of the desired state: the edge applies the version of the retained message, also a lower
 * one (the cloud state of the simulation starts again after a restart). Only the cloud may write these topics
 * (broker ACL). A message the point refuses is acknowledged as `rejected`; the previous configuration stays.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CLOUD_SOURCE, cfgRulesEventSchema, cfgZonesEventSchema, parseEvent, rulesConfigSchema, zonesConfigSchema } from '@gchub/edge-contract'
import type { CfgAck, RulesConfig, ZonesConfig } from '@gchub/edge-contract'
import { z } from 'zod'

export type ConfigOutcome
  = | { kind: 'ack', ack: Omit<CfgAck, 'appliedAt'> }
    /** Nothing to answer: no valid version in the message. */
    | { kind: 'ignored', reason: string }

/** Applies a validated configuration. Returns `null` when applied, or the reason it was refused. */
export type ApplyFn<T> = (config: T) => string | null

const storedZones = z.strictObject({ version: z.number().int().min(1), zones: z.array(z.unknown()).max(40) })
const storedRules = z.strictObject({ version: z.number().int().min(1), rules: z.array(z.unknown()).max(20) })

export interface DesiredConfigOptions {
  /** File of the applied zones. The rules go to `rules.json` in the same folder. */
  file: string
  pointId: string
}

export class DesiredConfig {
  readonly #zonesFile: string
  readonly #rulesFile: string
  readonly #pointId: string
  #zonesVersion = 0
  #rulesVersion = 0

  constructor(options: DesiredConfigOptions) {
    this.#zonesFile = options.file
    this.#rulesFile = join(dirname(options.file), 'rules.json')
    this.#pointId = options.pointId
    this.#zonesVersion = readVersion(this.#zonesFile, storedZones)
    this.#rulesVersion = readVersion(this.#rulesFile, storedRules)
  }

  /** Version of `cfg/zones` the edge applied. 0 means none. */
  get zonesVersion(): number { return this.#zonesVersion }
  /** Version of `cfg/rules` the edge applied. 0 means none. */
  get rulesVersion(): number { return this.#rulesVersion }

  /** Handles one `cfg/zones` payload. Never throws on bad input. */
  applyZones(payload: Uint8Array, apply: ApplyFn<ZonesConfig> = () => null): ConfigOutcome {
    const parsed = parseEvent(cfgZonesEventSchema, payload)
    if (!parsed.ok) return { kind: 'ignored', reason: `invalid zones: ${parsed.reason}` }
    const config: ZonesConfig = parsed.event.data
    const outcome = this.#apply('zones', parsed.event.source, config, apply, this.#zonesFile, { version: config.version, zones: config.zones })
    if (outcome.kind === 'ack' && outcome.ack.status === 'applied') this.#zonesVersion = config.version
    return outcome
  }

  /** Handles one `cfg/rules` payload. Never throws on bad input. */
  applyRules(payload: Uint8Array, apply: ApplyFn<RulesConfig> = () => null): ConfigOutcome {
    const parsed = parseEvent(cfgRulesEventSchema, payload)
    if (!parsed.ok) return { kind: 'ignored', reason: `invalid rules: ${parsed.reason}` }
    const config: RulesConfig = parsed.event.data
    const outcome = this.#apply('rules', parsed.event.source, config, apply, this.#rulesFile, { version: config.version, rules: config.rules })
    if (outcome.kind === 'ack' && outcome.ack.status === 'applied') this.#rulesVersion = config.version
    return outcome
  }

  #apply<T extends { version: number, pointId: string }>(kind: 'zones' | 'rules', source: string, config: T, apply: ApplyFn<T>, file: string, stored: unknown): ConfigOutcome {
    const ack = { kind, version: config.version }
    if (source !== CLOUD_SOURCE || config.pointId !== this.#pointId) return { kind: 'ack', ack: { ...ack, status: 'rejected' } }
    let refused: string | null
    try {
      refused = apply(config)
    }
    catch {
      refused = 'apply failed'
    }
    if (refused !== null) return { kind: 'ack', ack: { ...ack, status: 'rejected' } }
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(`${file}.tmp`, JSON.stringify(stored), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    }
    catch {
      return { kind: 'ack', ack: { ...ack, status: 'failed' } }
    }
    return { kind: 'ack', ack: { ...ack, status: 'applied' } }
  }
}

function readVersion(file: string, schema: typeof storedZones | typeof storedRules): number {
  try {
    return schema.parse(JSON.parse(readFileSync(file, 'utf8'))).version
  }
  catch {
    return 0
  }
}

/**
 * The configuration stored by a previous run, so a restart starts from it before the retained message arrives.
 * `null` when there is none or it does not validate.
 */
export function readStoredConfig(file: string, pointId: string): { zones: ZonesConfig | null, rules: RulesConfig | null } {
  const read = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    }
    catch {
      return null
    }
  }
  const at = new Date(0).toISOString()
  const zonesRaw = storedZones.safeParse(read(file))
  const rulesRaw = storedRules.safeParse(read(join(dirname(file), 'rules.json')))
  const zones = zonesRaw.success ? zonesConfigSchema.safeParse({ ...zonesRaw.data, pointId, publishedAt: at }) : null
  const rules = rulesRaw.success ? rulesConfigSchema.safeParse({ ...rulesRaw.data, pointId, publishedAt: at }) : null
  return { zones: zones?.success === true ? zones.data : null, rules: rules?.success === true ? rules.data : null }
}
