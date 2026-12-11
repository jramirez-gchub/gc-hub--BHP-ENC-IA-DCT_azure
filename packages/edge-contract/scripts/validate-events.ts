/**
 * Validates edge messages with the real contract: `parseTopic`, the envelope schema of the topic, `parseEvent`
 * (size, JSON and schema with every refine rule) and the `source` of the topic.
 *
 * Input: NDJSON files (or stdin), one `{ "topic": string, "payload": string | object }` per line. A string payload
 * is the exact text the edge sent. Exit code 0 when every line is valid, 1 otherwise (also when there is no line).
 *
 * Usage: node packages/edge-contract/scripts/validate-events.ts <file.ndjson>...
 * The Python edge (`apps/edge`) writes such files with `HSS_EDGE_DUMP_DIR` in its tests.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { eventSchemaForTopic, expectedSource, parseEvent, parseTopic, TOPIC_SPECS } from '../src/index.ts'

const MAX_LINE_CHARS = 256 * 1024

export type Verdict = { ok: true } | { ok: false, reason: string }

/** Verdict of the contract for one message the edge publishes on `topic`. Never throws. */
export function validateEvent(topic: unknown, payload: unknown): Verdict {
  if (typeof topic !== 'string') return { ok: false, reason: 'topic is not a string' }
  const parsed = parseTopic(topic)
  if (parsed === null) return { ok: false, reason: 'not a contract topic' }
  if (TOPIC_SPECS[parsed.kind].direction !== 'edge_to_cloud') return { ok: false, reason: 'not an edge to cloud topic' }
  const schema = eventSchemaForTopic(parsed.kind, parsed.command)
  if (schema === null) return { ok: false, reason: 'no schema for the topic' }
  let text: string
  try {
    text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  }
  catch {
    return { ok: false, reason: 'payload is not JSON' }
  }
  if (typeof text !== 'string') return { ok: false, reason: 'payload is missing' }
  const result = parseEvent(schema, text)
  if (!result.ok) return { ok: false, reason: result.detail === undefined ? result.reason : `${result.reason}: ${result.detail}` }
  const { source } = result.event as { source: string }
  if (source !== expectedSource(parsed)) return { ok: false, reason: 'source does not match the topic' }
  return { ok: true }
}

/** Validates every line. Returns the report lines and the count of failures. */
export function validateNdjson(text: string, label: string): { lines: string[], failures: number, total: number } {
  const lines: string[] = []
  let failures = 0
  let total = 0
  text.split('\n').forEach((line, index) => {
    if (line.trim() === '') return
    total++
    const where = `${label}:${index + 1}`
    if (line.length > MAX_LINE_CHARS) {
      failures++
      lines.push(`FAIL ${where}: line too long`)
      return
    }
    let record: unknown
    try {
      record = JSON.parse(line)
    }
    catch {
      failures++
      lines.push(`FAIL ${where}: line is not JSON`)
      return
    }
    const { topic, payload } = (typeof record === 'object' && record !== null ? record : {}) as { topic?: unknown, payload?: unknown }
    const verdict = validateEvent(topic, payload)
    if (verdict.ok) lines.push(`ok   ${where} ${String(topic)}`)
    else {
      failures++
      lines.push(`FAIL ${where} ${String(topic)}: ${verdict.reason}`)
    }
  })
  return { lines, failures, total }
}

function main(files: string[]): number {
  const inputs = files.length === 0
    ? [{ label: 'stdin', text: readFileSync(0, 'utf8') }]
    : files.map(file => ({ label: file, text: readFileSync(file, 'utf8') }))
  let failures = 0
  let total = 0
  for (const input of inputs) {
    const report = validateNdjson(input.text, input.label)
    for (const line of report.lines) console.log(line)
    failures += report.failures
    total += report.total
  }
  console.log(`${total} events, ${total - failures} valid, ${failures} invalid`)
  return failures === 0 && total > 0 ? 0 : 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
