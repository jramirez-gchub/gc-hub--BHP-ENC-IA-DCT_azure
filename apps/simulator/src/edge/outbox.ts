/**
 * Disk outbox of the edge (store and forward). Every outgoing event gets its CloudEvents `id` and its
 * per-source `seq` once, at enqueue time, and is written to disk before any send attempt. A send removes
 * the file after the broker confirmed it (PUBACK). A restart reads the files back and continues the sequence.
 *
 * Layout of the folder: `seq` (last sequence assigned) and `<12-digit seq>.json` (one pending event each).
 * Files are written under a temporary name and renamed, so a crash never leaves a half file.
 * Bound: when the outbox is full, telemetry goes first, then any other class except findings.
 * A finding is never dropped: the outbox grows past the bound instead and logs a warning.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'

export const OUTBOX_CLASSES = ['finding', 'evidence', 'health', 'telemetry', 'state', 'response', 'ack', 'inventory', 'observations', 'update'] as const
export type OutboxClass = (typeof OUTBOX_CLASSES)[number]

const itemSchema = z.strictObject({
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  id: z.uuid(),
  class: z.enum(OUTBOX_CLASSES),
  topic: z.string().min(1).max(128),
  qos: z.union([z.literal(0), z.literal(1)]),
  retain: z.boolean(),
  type: z.string().min(1).max(80),
  /** Time the event happened. It never changes, however often the event is sent. */
  time: z.string().min(1).max(40),
  /** MQTT 5 correlation data of the request this event answers, base64. */
  correlation: z.string().max(400).nullable(),
  data: z.unknown(),
})
export type OutboxItem = z.infer<typeof itemSchema>

export type OutboxEntry = Omit<OutboxItem, 'seq' | 'id'> & { id?: string }

export interface OutboxOptions {
  dir: string
  /** Soft bound on the number of pending events. Default 5000. */
  maxItems?: number
  log: Logger
}

const SEQ_FILE = 'seq'

export class Outbox {
  readonly #dir: string
  readonly #max: number
  readonly #log: Logger
  readonly #items = new Map<number, OutboxItem>()
  #lastSeq = 0
  #dropped = 0

  constructor(options: OutboxOptions) {
    this.#dir = options.dir
    this.#max = options.maxItems ?? 5000
    this.#log = options.log
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    this.#load()
  }

  get length(): number { return this.#items.size }
  get lastSeq(): number { return this.#lastSeq }
  /** Events dropped by the bound since the process started. */
  get dropped(): number { return this.#dropped }

  /** Persists the event and returns it with its `id` and `seq`. Items dropped by the bound are in `dropped`. */
  enqueue(entry: OutboxEntry): { item: OutboxItem, dropped: OutboxItem[] } {
    const dropped: OutboxItem[] = []
    while (this.#items.size >= this.#max) {
      const victim = this.#victim()
      if (victim === undefined) {
        this.#log.warn('outbox over its bound: only findings are pending', { length: this.#items.size, max: this.#max })
        break
      }
      this.#remove(victim.seq)
      this.#dropped++
      dropped.push(victim)
    }
    const seq = this.#lastSeq + 1
    // The counter reaches the disk first: a crash after this write only leaves a gap, never a repeated seq.
    this.#writeAtomic(SEQ_FILE, String(seq))
    this.#lastSeq = seq
    const item: OutboxItem = { ...entry, seq, id: entry.id ?? randomUUID() }
    this.#writeAtomic(`${String(seq).padStart(12, '0')}.json`, JSON.stringify(item))
    this.#items.set(seq, item)
    return { item, dropped }
  }

  /** The oldest pending event, or `undefined`. */
  peek(): OutboxItem | undefined {
    let head: OutboxItem | undefined
    for (const item of this.#items.values()) {
      if (head === undefined || item.seq < head.seq) head = item
    }
    return head
  }

  /** Removes a delivered event. */
  ack(seq: number): void {
    this.#remove(seq)
  }

  /** Pending events in `seq` order. */
  list(): OutboxItem[] {
    return [...this.#items.values()].sort((a, b) => a.seq - b.seq)
  }

  #victim(): OutboxItem | undefined {
    const pending = this.list()
    return pending.find(item => item.class === 'telemetry') ?? pending.find(item => item.class !== 'finding')
  }

  #remove(seq: number): void {
    if (!this.#items.delete(seq)) return
    rmSync(join(this.#dir, `${String(seq).padStart(12, '0')}.json`), { force: true })
  }

  #writeAtomic(name: string, content: string): void {
    const target = join(this.#dir, name)
    const temp = `${target}.tmp`
    writeFileSync(temp, content, { mode: 0o600 })
    renameSync(temp, target)
  }

  #load(): void {
    let last = 0
    try {
      const stored = Number.parseInt(readFileSync(join(this.#dir, SEQ_FILE), 'utf8'), 10)
      if (Number.isSafeInteger(stored) && stored > 0) last = stored
    }
    catch {
      // First start: no counter yet.
    }
    for (const name of readdirSync(this.#dir)) {
      if (name.endsWith('.tmp')) {
        rmSync(join(this.#dir, name), { force: true })
        continue
      }
      if (!/^\d{12}\.json$/.test(name)) continue
      try {
        const item = itemSchema.parse(JSON.parse(readFileSync(join(this.#dir, name), 'utf8')))
        this.#items.set(item.seq, item)
        last = Math.max(last, item.seq)
      }
      catch {
        this.#log.warn('corrupt outbox file moved aside', { file: name })
        renameSync(join(this.#dir, name), join(this.#dir, `${name}.corrupt`))
      }
    }
    this.#lastSeq = last
  }
}
