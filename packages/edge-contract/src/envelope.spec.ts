import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { edgeSource, eventSchema, makeEvent, MAX_MESSAGE_BYTES, parseEvent } from './envelope.ts'
import { findingEventSchema } from './messages.ts'
import * as s from './testing/samples.ts'

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

describe('makeEvent', () => {
  it('builds a valid CloudEvents envelope', () => {
    const event = makeEvent({ type: s.MESSAGE_TYPES.finding, source: edgeSource('P-01'), data: s.findingSample, seq: 5 })
    expect(event.specversion).toBe('1.0')
    expect(event.datacontenttype).toBe('application/json')
    expect(findingEventSchema.safeParse(event).success).toBe(true)
  })

  it('keeps an explicit id for a retry', () => {
    const a = makeEvent({ type: 'x', source: 'gchub/cloud', data: {}, seq: 1, id: s.UUID_A })
    expect(a.id).toBe(s.UUID_A)
  })
})

describe('parseEvent', () => {
  const event = s.edgeEvent(s.MESSAGE_TYPES.finding, s.findingSample)

  it('parses a valid message from bytes and from a string', () => {
    const fromBytes = parseEvent(findingEventSchema, encode(event))
    expect(fromBytes.ok).toBe(true)
    expect(parseEvent(findingEventSchema, JSON.stringify(event)).ok).toBe(true)
  })

  it('rejects an oversize message before parsing', () => {
    const big = new Uint8Array(MAX_MESSAGE_BYTES + 1).fill(0x7b) // "{" bytes are not valid JSON
    expect(parseEvent(findingEventSchema, big)).toEqual({ ok: false, reason: 'too_large' })
    expect(parseEvent(findingEventSchema, 'a'.repeat(MAX_MESSAGE_BYTES + 1))).toEqual({ ok: false, reason: 'too_large' })
    // multi-byte characters: few chars, too many bytes
    expect(parseEvent(findingEventSchema, 'é'.repeat(MAX_MESSAGE_BYTES / 2 + 1))).toEqual({ ok: false, reason: 'too_large' })
  })

  it('returns ok false for invalid JSON, invalid UTF-8 and invalid shape without throwing', () => {
    expect(parseEvent(findingEventSchema, '{nope')).toEqual({ ok: false, reason: 'invalid_json' })
    expect(parseEvent(findingEventSchema, new Uint8Array([0xff, 0xfe, 0xfd]))).toEqual({ ok: false, reason: 'invalid_utf8' })
    const result = parseEvent(findingEventSchema, encode({ ...event, extra: true }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('invalid_schema')
    for (const text of ['null', '[]', '1', '"x"']) expect(parseEvent(findingEventSchema, text).ok).toBe(false)
  })

  it('rejects bad envelope fields', () => {
    for (const patch of [
      { specversion: '0.3' }, { id: 'abc' }, { source: 'gchub/edge/P-1' }, { source: 'evil' },
      { datacontenttype: 'text/plain' }, { seq: -1 }, { seq: 1.5 }, { time: 'yesterday' }, { sentat: undefined },
    ]) {
      expect(findingEventSchema.safeParse({ ...event, ...patch }).success).toBe(false)
    }
  })

  it('works with any data schema', () => {
    const schema = eventSchema('cl.gchub.test.v1', z.strictObject({ a: z.number() }))
    const ok = parseEvent(schema, encode(s.edgeEvent('cl.gchub.test.v1', { a: 1 })))
    expect(ok.ok).toBe(true)
  })
})
