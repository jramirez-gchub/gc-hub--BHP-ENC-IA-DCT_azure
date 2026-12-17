import { describe, expect, it } from 'vitest'
import { decisionBodySchema, findingsQuerySchema, mlacStateSchema, ptzCommandSchema, summaryQuerySchema } from './tower'

describe('findingsQuerySchema', () => {
  it('applies defaults', () => {
    expect(findingsQuerySchema.parse({})).toMatchObject({ shift: 'all', sort: 'review_then_time', page: 1, pageSize: 25 })
  })

  it('parses CSV lists and removes duplicates', () => {
    const q = findingsQuerySchema.parse({ pointIds: 'P-01, P-02,P-01', review: 'pending,escalated', typeIds: 'no_helmet' })
    expect(q.pointIds).toEqual(['P-01', 'P-02'])
    expect(q.review).toEqual(['pending', 'escalated'])
  })

  it.each([
    [{ pageSize: '101' }, 'pageSize over 100'],
    [{ pointIds: 'P-1' }, 'bad point id'],
    [{ pointIds: 'P-01,../etc' }, 'path in a list'],
    [{ typeIds: 'face_recognition' }, 'unknown event type'],
    [{ q: 'x'.repeat(21) }, 'search over 20 chars'],
    [{ personId: '42' }, 'extra field'],
    [{ from: '2027-02-01T00:00:00Z' }, 'from without period=custom'],
    [{ period: 'custom', from: '2027-02-01T00:00:00Z' }, 'custom without to'],
    [{ period: 'custom', from: '2027-02-10T00:00:00Z', to: '2027-02-01T00:00:00Z' }, 'from after to'],
    [{ period: 'custom', from: '2026-11-01T00:00:00Z', to: '2027-02-01T00:00:00Z' }, 'more than 60 days'],
  ].map(([input, label]) => ({ input, label })))('rejects $label', ({ input }) => {
    expect(findingsQuerySchema.safeParse(input).success).toBe(false)
  })

  it('accepts a custom range of 60 days', () => {
    expect(summaryQuerySchema.safeParse({ period: 'custom', from: '2027-01-01T00:00:00Z', to: '2027-03-02T00:00:00Z' }).success).toBe(true)
  })
})

describe('decisionBodySchema', () => {
  it('accepts a confirmation without note', () => {
    expect(decisionBodySchema.safeParse({ decision: 'confirm' }).success).toBe(true)
  })

  it('needs a reason to dismiss (RH-2)', () => {
    expect(decisionBodySchema.safeParse({ decision: 'dismiss' }).success).toBe(false)
    expect(decisionBodySchema.safeParse({ decision: 'dismiss', reason: 'because' }).success).toBe(false)
    expect(decisionBodySchema.safeParse({ decision: 'dismiss', reason: 'false_positive' }).success).toBe(true)
  })

  it('needs a recipient and a note to escalate', () => {
    expect(decisionBodySchema.safeParse({ decision: 'escalate', escalatedTo: 'HSS BHP · Jefe de área' }).success).toBe(false)
    expect(decisionBodySchema.safeParse({ decision: 'escalate', escalatedTo: 'HSS BHP · Jefe de área', note: 'Charla preventiva' }).success).toBe(true)
    // Free text could carry a person name (PR-1): only the closed list of roles is valid.
    expect(decisionBodySchema.safeParse({ decision: 'escalate', escalatedTo: 'Juan Pérez', note: 'x' }).success).toBe(false)
  })

  it('rejects extra fields and unknown decisions', () => {
    expect(decisionBodySchema.safeParse({ decision: 'confirm', decidedBy: 'someone' }).success).toBe(false)
    expect(decisionBodySchema.safeParse({ decision: 'approve' }).success).toBe(false)
  })
})

describe('mlacStateSchema', () => {
  const state = { state: 'idle', stage: null, stageDone: 0, stageTotal: 0, elapsedSec: 0, points: 0, message: null, requirements: [] }

  it('accepts a state and refuses a value out of the contract', () => {
    expect(mlacStateSchema.safeParse(state).success).toBe(true)
    for (const bad of [{ state: 'paused' }, { points: -1 }, { elapsedSec: -1 }, { requirements: [{ id: 'niebla', ok: true }] }, { extra: 1 }]) {
      expect(mlacStateSchema.safeParse({ ...state, ...bad }).success).toBe(false)
    }
  })
})

describe('ptzCommandSchema', () => {
  it('takes an aim point inside the frame only', () => {
    expect(ptzCommandSchema.safeParse({ action: 'aim', x: 0, y: 1 }).success).toBe(true)
    for (const bad of [{ x: -0.1 }, { x: 1.1 }, { y: -0.1 }, { z: 1 }]) {
      expect(ptzCommandSchema.safeParse({ action: 'aim', x: 0.5, y: 0.5, ...bad }).success).toBe(false)
    }
  })

  it('limits movement per command', () => {
    expect(ptzCommandSchema.safeParse({ action: 'move', panDelta: 10 }).success).toBe(true)
    expect(ptzCommandSchema.safeParse({ action: 'move', panDelta: 400 }).success).toBe(false)
    expect(ptzCommandSchema.safeParse({ action: 'zoom', zoomDelta: 1.5 }).success).toBe(false)
  })
})
