/** Bounded set of seen `source` + `id` pairs. The oldest pair leaves first when the set is full. */
export class SeenSet {
  private readonly keys = new Set<string>()
  private readonly max: number

  constructor(max = 50_000) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer')
    this.max = max
  }

  /** Returns `true` if the pair was already seen (a duplicate). Otherwise remembers it. */
  seen(source: string, id: string): boolean {
    const key = `${source}|${id}`
    if (this.keys.has(key)) return true
    this.keys.add(key)
    if (this.keys.size > this.max) {
      const oldest = this.keys.values().next()
      if (!oldest.done) this.keys.delete(oldest.value)
    }
    return false
  }

  get size(): number {
    return this.keys.size
  }
}

export type SequenceObservation
  = | { kind: 'first', seq: number }
    | { kind: 'in_order', seq: number }
    | { kind: 'gap', seq: number, expected: number, missing: number }
    /** The sequence is lower than the highest one seen: a late or reordered message. */
    | { kind: 'reordered', seq: number, highest: number }
    | { kind: 'duplicate', seq: number }
    /** Sequence 0 is the Will message. It is not part of the sequence. */
    | { kind: 'ignored', seq: number }

/** Per-source sequence checker. It reports gaps and reordering. It never throws on bad input. */
export class SequenceGapDetector {
  private readonly highest = new Map<string, number>()
  private readonly maxSources: number

  constructor(maxSources = 1000) {
    if (!Number.isInteger(maxSources) || maxSources < 1) throw new RangeError('maxSources must be a positive integer')
    this.maxSources = maxSources
  }

  observe(source: string, seq: number): SequenceObservation {
    if (!Number.isSafeInteger(seq) || seq <= 0) return { kind: 'ignored', seq }
    const last = this.highest.get(source)
    if (last === undefined) {
      this.remember(source, seq)
      return { kind: 'first', seq }
    }
    if (seq === last) return { kind: 'duplicate', seq }
    if (seq < last) return { kind: 'reordered', seq, highest: last }
    this.remember(source, seq)
    if (seq === last + 1) return { kind: 'in_order', seq }
    return { kind: 'gap', seq, expected: last + 1, missing: seq - last - 1 }
  }

  private remember(source: string, seq: number): void {
    this.highest.delete(source)
    this.highest.set(source, seq)
    if (this.highest.size > this.maxSources) {
      const oldest = this.highest.keys().next()
      if (!oldest.done) this.highest.delete(oldest.value)
    }
  }
}
