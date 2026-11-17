import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Outbox } from './outbox.ts'
import type { OutboxClass, OutboxEntry } from './outbox.ts'
import { silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function entry(cls: OutboxClass, time = '2026-11-12T10:00:00.000Z'): OutboxEntry {
  return { class: cls, topic: 'gchub/v2/P-01/tel', qos: 1, retain: false, type: 'cl.gchub.edge.telemetry.v1', time, correlation: null, data: { n: 1 } }
}

function make(max?: number): { box: Outbox, dir: string } {
  const dir = tempDir()
  dirs.push(dir)
  return { box: new Outbox({ dir, maxItems: max, log: silentLogger() }), dir }
}

describe('Outbox', () => {
  it('assigns an increasing seq and a uuid once, and keeps the order', () => {
    const { box } = make()
    const a = box.enqueue(entry('finding')).item
    const b = box.enqueue(entry('health')).item
    expect([a.seq, b.seq]).toEqual([1, 2])
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(box.peek()?.seq).toBe(1)
    box.ack(1)
    expect(box.peek()?.seq).toBe(2)
    expect(box.length).toBe(1)
  })

  it('survives a restart: pending events stay, the seq continues, `time` is unchanged', () => {
    const { box, dir } = make()
    box.enqueue(entry('finding', '2026-11-12T09:00:00.000Z'))
    const second = box.enqueue(entry('finding', '2026-11-12T09:00:05.000Z')).item
    box.ack(1)
    const again = new Outbox({ dir, log: silentLogger() })
    expect(again.list()).toEqual([second])
    expect(again.enqueue(entry('health')).item.seq).toBe(3)
  })

  it('never reuses a seq after everything was delivered and the process restarted', () => {
    const { box, dir } = make()
    box.enqueue(entry('finding'))
    box.ack(1)
    expect(readdirSync(dir).filter(name => name.endsWith('.json'))).toEqual([])
    expect(new Outbox({ dir, log: silentLogger() }).enqueue(entry('finding')).item.seq).toBe(2)
  })

  it('drops telemetry first when it is full and never drops a finding', () => {
    const { box } = make(3)
    box.enqueue(entry('finding'))
    box.enqueue(entry('telemetry'))
    box.enqueue(entry('health'))
    const result = box.enqueue(entry('finding'))
    expect(result.dropped.map(item => item.class)).toEqual(['telemetry'])
    expect(box.list().map(item => item.class)).toEqual(['finding', 'health', 'finding'])
    box.enqueue(entry('finding'))
    expect(box.list().map(item => item.class)).toEqual(['finding', 'finding', 'finding'])
    // Only findings left: the outbox grows past its bound instead of dropping one.
    box.enqueue(entry('finding'))
    expect(box.list().map(item => item.class)).toEqual(['finding', 'finding', 'finding', 'finding'])
    expect(box.dropped).toBe(2)
  })

  it('moves a corrupt file aside and keeps going', () => {
    const { dir } = make()
    writeFileSync(join(dir, `${'1'.padStart(12, '0')}.json`), '{"seq":1,"extra":true}')
    const log = silentLogger()
    const box = new Outbox({ dir, log })
    expect(box.length).toBe(0)
    expect(log.warnings).toContain('corrupt outbox file moved aside')
    expect(readdirSync(dir).some(name => name.endsWith('.corrupt'))).toBe(true)
  })
})
