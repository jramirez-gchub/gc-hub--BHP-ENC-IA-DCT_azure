// Aggregated log lines of the ingestion (sim mode). An edge that sends many invalid messages, or a link with many
// sequence gaps, must not write one log line per message. Per action and source: at most one line per interval
// (60 s). The line has the number of events since the previous line and the count per reason. The counters of
// `IngestStats` still count every message.

type LogValue = string | number | boolean | null | undefined
export type LogFn = (action: string, data: Record<string, LogValue>) => void

export const LOG_INTERVAL_MS = 60_000
/** Bound of the map of keys. Sources match fixed patterns; past this bound, keys share the source "other". */
const MAX_KEYS = 512

interface Entry {
  action: string
  source: string
  nextAtMs: number
  pending: number
  reasons: Map<string, number>
  last: Record<string, LogValue>
}

export interface LogThrottle {
  /** One event. It writes a line now if the key wrote no line in the last interval; else it only counts. */
  note: (action: string, source: string, reason: string, data?: Record<string, LogValue>) => void
  /** Writes the counted events of every key whose interval ended (the presence timer calls it). */
  flush: () => void
}

export function createLogThrottle(log: LogFn, now: () => number = () => Date.now(), intervalMs = LOG_INTERVAL_MS): LogThrottle {
  const entries = new Map<string, Entry>()

  const write = (entry: Entry, at: number) => {
    const reasons = [...entry.reasons].map(([reason, n]) => `${reason}:${n}`).join(',')
    log(entry.action, { ...entry.last, source: entry.source, count: entry.pending, reasons, intervalSeconds: Math.round(intervalMs / 1000) })
    entry.pending = 0
    entry.reasons.clear()
    entry.nextAtMs = at + intervalMs
  }

  return {
    note(action, source, reason, data = {}) {
      const at = now()
      let key = `${action}\u0000${source}`
      if (!entries.has(key) && entries.size >= MAX_KEYS) {
        source = 'other'
        key = `${action}\u0000other`
      }
      let entry = entries.get(key)
      if (!entry) {
        entry = { action, source, nextAtMs: 0, pending: 0, reasons: new Map(), last: {} }
        entries.set(key, entry)
      }
      entry.pending++
      entry.reasons.set(reason, (entry.reasons.get(reason) ?? 0) + 1)
      entry.last = data
      if (at >= entry.nextAtMs) write(entry, at)
    },
    flush() {
      const at = now()
      for (const [key, entry] of entries) {
        if (at < entry.nextAtMs) continue
        if (entry.pending > 0) write(entry, at)
        // A quiet key leaves the map: its next event writes at once.
        else entries.delete(key)
      }
    },
  }
}
