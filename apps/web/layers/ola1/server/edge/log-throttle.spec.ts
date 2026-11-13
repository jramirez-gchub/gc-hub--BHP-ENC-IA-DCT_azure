import { describe, expect, it } from 'vitest'
import { createLogThrottle } from './log-throttle'

function setup() {
  let now = 1_000_000
  const lines: { action: string, data: Record<string, unknown> }[] = []
  const throttle = createLogThrottle((action, data) => lines.push({ action, data }), () => now)
  return { throttle, lines, advance: (ms: number) => { now += ms } }
}

describe('createLogThrottle', () => {
  it('writes the first event at once and then at most one line per minute and source', () => {
    const { throttle, lines, advance } = setup()
    for (let i = 0; i < 1000; i++) throttle.note('edge_message_invalid', 'P-01', i % 2 ? 'invalid_json' : 'too_large', { kind: 'finding' })
    expect(lines).toEqual([{ action: 'edge_message_invalid', data: { kind: 'finding', source: 'P-01', count: 1, reasons: 'too_large:1', intervalSeconds: 60 } }])
    advance(59_999)
    throttle.flush()
    expect(lines).toHaveLength(1)
    advance(1)
    throttle.flush()
    expect(lines).toHaveLength(2)
    expect(lines[1]!.data).toMatchObject({ source: 'P-01', count: 999, reasons: 'invalid_json:500,too_large:499' })
  })

  it('keeps one interval per action and source', () => {
    const { throttle, lines } = setup()
    throttle.note('edge_message_invalid', 'P-01', 'invalid_json')
    throttle.note('edge_message_invalid', 'P-02', 'invalid_json')
    throttle.note('edge_sequence_gap', 'P-01', 'gap')
    throttle.note('edge_sequence_gap', 'P-01', 'gap')
    expect(lines.map(l => `${l.action} ${String(l.data.source)}`)).toEqual(['edge_message_invalid P-01', 'edge_message_invalid P-02', 'edge_sequence_gap P-01'])
  })

  it('writes nothing on flush for a quiet source, and writes its next event at once', () => {
    const { throttle, lines, advance } = setup()
    throttle.note('edge_sequence_gap', 'edge/P-01', 'gap')
    advance(60_000)
    throttle.flush()
    advance(60_000)
    throttle.flush()
    expect(lines).toHaveLength(1)
    throttle.note('edge_sequence_gap', 'edge/P-01', 'gap')
    expect(lines).toHaveLength(2)
  })

  it('bounds the number of keys: new sources past the bound share the source "other"', () => {
    const { throttle, lines } = setup()
    for (let i = 0; i < 600; i++) throttle.note('edge_message_invalid', `S-${i}`, 'invalid_json')
    expect(lines).toHaveLength(513)
    expect(lines.at(-1)!.data.source).toBe('other')
  })
})
