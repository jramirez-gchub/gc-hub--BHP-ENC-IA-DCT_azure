import { describe, expect, it } from 'vitest'
import { makeFinding } from '../edge/test-support.ts'
import { buildReconciliation, DeliveryTracker } from './reconciliation.ts'

describe('reconciliation maths', () => {
  it('counts generated, delivered, pending and late; the delay is the acknowledgement minus the generation', () => {
    let now = 1_000_000
    const tracker = new DeliveryTracker(() => now)
    const a = makeFinding()
    const b = makeFinding({ evidence: { thumbnail: true, clip: true } })
    const c = makeFinding()
    for (const f of [a, b, c]) tracker.generated(f.id)
    now += 2000
    tracker.sent(a.id, 'open')
    tracker.acked(a.id, 'open')
    now += 150_000
    tracker.sent(b.id, 'open')
    tracker.acked(b.id, 'open')
    tracker.evidence(b.id, 'thumbnail', 'uploaded')
    tracker.evidence(b.id, 'clip', 'rejected')
    tracker.duplicateSent(3)
    tracker.outOfOrderSent()
    const rec = buildReconciliation({ findings: [c, b, a], tracker, droppedByPolicy: 4, now: () => now })
    expect(rec.totals).toEqual({
      generated: 3, delivered: 2, pending: 1, late: 1, droppedByPolicy: 4, duplicatesSentOnPurpose: 3, outOfOrderSentOnPurpose: 1, evidenceUploaded: 1, evidenceRejected: 1,
    })
    // Oldest first.
    expect(rec.findings.map(f => f.findingId)).toEqual([a.id, b.id, c.id])
    expect(rec.findings[0]).toMatchObject({ delaySec: 2, late: false, delivered: true, evidence: { thumbnail: 'none', clip: 'none' } })
    expect(rec.findings[1]).toMatchObject({ delaySec: 152, late: true, evidence: { thumbnail: 'uploaded', clip: 'rejected' } })
    expect(rec.findings[2]).toMatchObject({ delaySec: null, delivered: false, sentAt: null, acknowledgedAt: null })
  })

  it('a finding the edge never saw is pending, and the evidence of a finding with files is pending until a result', () => {
    const tracker = new DeliveryTracker(() => 5000)
    const f = makeFinding({ evidence: { thumbnail: true, clip: false } })
    tracker.generated(f.id)
    const rec = buildReconciliation({ findings: [f], tracker, droppedByPolicy: 0, now: () => 9000 })
    expect(rec.findings[0]).toMatchObject({ delivered: false, evidence: { thumbnail: 'pending', clip: 'none' } })
    expect(rec.totals.pending).toBe(1)
  })

  it('lists only the findings of this run: one without a record (before a reset) is left out and never resumed', () => {
    const tracker = new DeliveryTracker()
    const old = makeFinding()
    const current = makeFinding()
    tracker.generated(old.id)
    tracker.clear()
    tracker.generated(current.id)
    const rec = buildReconciliation({ findings: [current, old], tracker, droppedByPolicy: 0 })
    expect(rec.findings.map(f => f.findingId)).toEqual([current.id])
    const store = { list: () => [current, old] } as unknown as Parameters<DeliveryTracker['unacknowledged']>[0]
    expect(tracker.unacknowledged(store).map(f => f.id)).toEqual([current.id])
  })

  it('startRun leaves out the findings of the earlier run, even when the detector changes them later', () => {
    const tracker = new DeliveryTracker()
    const old = makeFinding()
    tracker.generated(old.id)
    tracker.startRun([old.id])
    // The evidence of the old finding becomes ready after the reset.
    tracker.generated(old.id)
    tracker.acked(old.id, 'open')
    tracker.evidence(old.id, 'clip', 'uploaded')
    const current = makeFinding()
    tracker.generated(current.id)
    const rec = buildReconciliation({ findings: [current, old], tracker, droppedByPolicy: 0 })
    expect(rec.findings.map(f => f.findingId)).toEqual([current.id])
    expect(rec.totals.evidenceUploaded).toBe(0)
    expect(tracker.resume(old.id)).toBeNull()
  })

  it('keeps the first times and the resume info; clear forgets everything', () => {
    let now = 100
    const tracker = new DeliveryTracker(() => now)
    tracker.generated('a')
    now = 200
    tracker.generated('a')
    tracker.captured('a', '2026-01-01T00:00:00.000Z')
    tracker.captured('a', 'later')
    tracker.acked('a', 'open')
    tracker.evidence('a', 'clip', 'uploaded')
    expect(tracker.resume('a')).toEqual({ capturedAt: '2026-01-01T00:00:00.000Z', openAcked: true, closeAcked: false, evidenceDone: new Set(['clip']) })
    expect(tracker.resume('b')).toBeNull()
    tracker.clear()
    expect(tracker.snapshot().records.size).toBe(0)
  })

  it('lists the findings that the cloud has not acknowledged', () => {
    const tracker = new DeliveryTracker()
    const a = makeFinding()
    const b = makeFinding()
    tracker.generated(b.id)
    tracker.acked(a.id, 'open')
    const store = { list: () => [b, a] } as unknown as Parameters<DeliveryTracker['unacknowledged']>[0]
    expect(tracker.unacknowledged(store).map(f => f.id)).toEqual([b.id])
  })
})
