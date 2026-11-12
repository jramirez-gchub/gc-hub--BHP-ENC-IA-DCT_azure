/**
 * Desired configuration of the edge (Fase 6): the retained `cfg/zones` message of its point.
 * The edge validates the message with the contract, stores the version on disk and answers on `cfg/ack`.
 * The cloud is the source of the desired state: the edge applies the version of the retained message, also a lower
 * one (the cloud state of the simulation starts again from the fixtures after a restart). Only the cloud may write
 * this topic (broker ACL).
 * The new `zonesVersion` goes out in the next state. The polygons are stored, not applied to the simulated world:
 * the detector of the simulator uses the zones of the scenario (decision of Fase 6, ADR 0019).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { CLOUD_SOURCE, cfgZonesEventSchema, parseEvent } from '@gchub/edge-contract'
import type { CfgAck, ZonesConfig } from '@gchub/edge-contract'
import { z } from 'zod'

export type ZonesOutcome
  = | { kind: 'ack', ack: Omit<CfgAck, 'appliedAt'> }
    /** Nothing to answer: no valid version in the message. */
    | { kind: 'ignored', reason: string }

const stored = z.strictObject({ version: z.number().int().min(1), zones: z.array(z.unknown()).max(40) })

export class DesiredConfig {
  readonly #file: string
  readonly #pointId: string
  #zonesVersion = 0

  constructor(options: { file: string, pointId: string }) {
    this.#file = options.file
    this.#pointId = options.pointId
    try {
      this.#zonesVersion = stored.parse(JSON.parse(readFileSync(this.#file, 'utf8'))).version
    }
    catch {
      this.#zonesVersion = 0
    }
  }

  /** Version of `cfg/zones` the edge applied. 0 means none. */
  get zonesVersion(): number { return this.#zonesVersion }

  /** Handles one `cfg/zones` payload. Never throws on bad input. */
  applyZones(payload: Uint8Array): ZonesOutcome {
    const parsed = parseEvent(cfgZonesEventSchema, payload)
    if (!parsed.ok) return { kind: 'ignored', reason: `invalid zones: ${parsed.reason}` }
    const event = parsed.event
    const config: ZonesConfig = event.data
    const ack = { kind: 'zones' as const, version: config.version }
    if (event.source !== CLOUD_SOURCE || config.pointId !== this.#pointId) return { kind: 'ack', ack: { ...ack, status: 'rejected' } }
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 })
      writeFileSync(`${this.#file}.tmp`, JSON.stringify({ version: config.version, zones: config.zones }), { mode: 0o600 })
      renameSync(`${this.#file}.tmp`, this.#file)
    }
    catch {
      return { kind: 'ack', ack: { ...ack, status: 'failed' } }
    }
    this.#zonesVersion = config.version
    return { kind: 'ack', ack: { ...ack, status: 'applied' } }
  }
}
