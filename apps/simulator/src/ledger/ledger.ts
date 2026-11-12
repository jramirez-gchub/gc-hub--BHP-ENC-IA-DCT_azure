/**
 * Ground-truth ledger: append-only NDJSON, one line per finding event. It holds no person identifier.
 * The wall clock is allowed here (and only here); tests inject it.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FindingSeverity, FindingType, Logger } from '../runtime/context.ts'

export type LedgerEvent = 'finding.opened' | 'finding.closed' | 'evidence.ready'

export interface LedgerEntry {
  event: LedgerEvent
  findingId: string
  type: FindingType
  severity: FindingSeverity
  point: string
  cameraId: string
  zoneId: string | null
  tick: number
  /** Simulated time, ISO 8601 with offset. */
  simTime: string
  /** Only for `evidence.ready`. */
  evidence?: 'thumbnail' | 'clip'
}

export interface Ledger {
  /** Absolute path of the NDJSON file. */
  readonly path: string
  /** Queues one line. It never blocks and never throws. Lines are written in call order. */
  append(entry: LedgerEntry): void
  /** Resolves when every queued line is written. */
  flush(): Promise<void>
  /** Flushes and refuses further lines. */
  close(): Promise<void>
}

export interface LedgerOptions {
  /** Folder of the ledger, normally `<dataDir>/ledger`. */
  dir: string
  /** Wall clock. Default: the system clock. */
  now?: () => Date
  log?: Logger
}

export function createLedger(options: LedgerOptions): Ledger {
  const now = options.now ?? (() => new Date())
  mkdirSync(options.dir, { recursive: true, mode: 0o700 })
  const stamp = now().toISOString().replace(/[:.]/g, '-')
  const path = join(options.dir, `ledger-${stamp}.ndjson`)
  // Create the file with mode 0600 before the first async append.
  appendFileSync(path, '', { mode: 0o600 })
  let chain: Promise<void> = Promise.resolve()
  let closed = false
  let warned = false

  const append = (entry: LedgerEntry): void => {
    if (closed) return
    const line = `${JSON.stringify({ ...entry, wallTime: now().toISOString() })}\n`
    chain = chain.then(() => appendFile(path, line, { mode: 0o600 })).catch((error: unknown) => {
      if (warned) return
      warned = true
      options.log?.warn('ledger write failed', { error: error instanceof Error ? error.message : 'unknown' })
    })
  }
  const flush = (): Promise<void> => chain
  const close = async (): Promise<void> => {
    closed = true
    await chain
  }
  return { path, append, flush, close }
}
