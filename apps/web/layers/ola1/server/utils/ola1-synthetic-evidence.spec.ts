import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Ola1Dataset } from './ola1-mock'
import { loadOla1Dataset } from './ola1-mock'
import { findingDetail } from './ola1-views'
import { alignSyntheticEvidence, boxesFor, loadThumbnailAnnotation, PLACEHOLDER_PERSON_BOX } from './ola1-synthetic-evidence'

const FIXTURES = fileURLToPath(new URL('../../../../../../fixtures/ola1', import.meta.url))

const person = (id: string, bbox: number[], helmet = true, vest = true) => ({ id, cls: 'persona', bbox, helmet, vest })
/** Synthetic annotation file with 3 frames. The thumbnail is the middle frame (f = 1). */
function sidecar(events: { type: string, track_id: string, start_f: number, end_f: number }[], objects: unknown[]) {
  return JSON.stringify({
    fps: 15,
    width: 1000,
    height: 500,
    events,
    frames_data: [{ f: 0, objects: [] }, { f: 1, objects }, { f: 2, objects: [] }],
  })
}

let dir: string
const resolveIn = (root: string) => async (name: string) => (/^[\w-]+\.json$/.test(name) ? join(root, name) : null)
/** Thumbnails that exist in the fake media folder. */
const mediaWith = (...names: string[]) => async (name: string) => (names.includes(name) ? `/media/${name}` : null)

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ola1-sidecar-'))
  // Helmet event active on the middle frame. P2 has full PPE. P3 has no vest (another finding).
  writeFileSync(join(dir, 'helmet.json'), sidecar(
    [{ type: 'sin_casco', track_id: 'P1', start_f: 0, end_f: 2 }, { type: 'sin_chaleco', track_id: 'P3', start_f: 0, end_f: 2 }],
    [person('P1', [100, 100, 50, 100], false), person('P2', [500, 200, 40, 80]), person('P3', [800, 300, 40, 80], true, false), { id: 'V1', cls: 'vehiculo', bbox: [0, 0, 10, 10] }],
  ))
  // The event ends before the middle frame: the thumbnail does not show it.
  writeFileSync(join(dir, 'late.json'), sidecar([{ type: 'sin_casco', track_id: 'P1', start_f: 2, end_f: 2 }], [person('P1', [100, 100, 50, 100])]))
  writeFileSync(join(dir, 'broken.json'), JSON.stringify({ width: 'x' }))
  writeFileSync(join(dir, 'huge.json'), ' '.repeat(5_000_001))
})

describe('loadThumbnailAnnotation', () => {
  it('reads the middle frame and normalizes the boxes', async () => {
    const annotation = await loadThumbnailAnnotation('helmet.mp4', resolveIn(dir))
    expect(annotation?.events.map(e => e.type)).toEqual(['sin_casco', 'sin_chaleco'])
    expect(annotation?.persons[0]).toEqual({ id: 'P1', bbox: [0.1, 0.2, 0.05, 0.2], compliant: false })
    expect(annotation?.persons).toHaveLength(3)
  })

  it('keeps only the events active on the thumbnail frame', async () => {
    expect((await loadThumbnailAnnotation('late.mp4', resolveIn(dir)))?.events).toEqual([])
  })

  it('returns null for a missing or invalid file', async () => {
    expect(await loadThumbnailAnnotation('missing.mp4', async () => null)).toBeNull()
    expect(await loadThumbnailAnnotation('broken.mp4', resolveIn(dir))).toBeNull()
    expect(await loadThumbnailAnnotation('huge.mp4', resolveIn(dir))).toBeNull()
  })
})

describe('boxesFor', () => {
  it('marks the event persons in red and the persons with full PPE in green', async () => {
    const annotation = (await loadThumbnailAnnotation('helmet.mp4', resolveIn(dir)))!
    expect(boxesFor(annotation, 'sin_casco', 'Sin casco')).toEqual([
      { label: 'Sin casco', ok: false, bbox: [0.1, 0.2, 0.05, 0.2] },
      { label: 'Persona con EPP', ok: true, bbox: [0.5, 0.4, 0.04, 0.16] },
    ])
  })
})

describe('alignSyntheticEvidence', () => {
  let ds: Ola1Dataset
  beforeAll(async () => {
    ds = await loadOla1Dataset(FIXTURES)
  })

  it('puts one box on the placeholder silhouette without the media folder', async () => {
    const copy = { ...ds, findings: ds.findings.slice(0, 20).map(f => ({ ...f })) }
    await alignSyntheticEvidence(copy, { sidecar: async () => null, media: async () => null })
    for (const f of copy.findings) expect(f.evidence.boxes).toEqual([{ label: ds.eventTypes.get(f.typeId)!.label, ok: false, bbox: PLACEHOLDER_PERSON_BOX }])
  })

  it('moves a finding to a video whose thumbnail shows its event type', async () => {
    const helmet = ds.findings.find(f => f.typeId === 'no_helmet')!
    const finding = { ...helmet, evidence: { ...helmet.evidence, syntheticSource: { video: 'late.mp4', startSeconds: 0, thumbnail: 'late_miniatura.jpg' } } }
    const other = { ...helmet, id: 'x', evidence: { ...helmet.evidence, syntheticSource: { video: 'helmet.mp4', startSeconds: 0, thumbnail: 'helmet_miniatura.jpg' } } }
    const copy = { ...ds, findings: [finding, other] }
    await alignSyntheticEvidence(copy, { sidecar: resolveIn(dir), media: mediaWith('late_miniatura.jpg', 'helmet_miniatura.jpg') })
    expect(copy.findings[0]!.evidence.syntheticSource).toEqual({ video: 'helmet.mp4', startSeconds: 0, thumbnail: 'helmet_miniatura.jpg' })
    expect(copy.findings[0]!.evidence.boxes[0]).toEqual({ label: 'Sin casco', ok: false, bbox: [0.1, 0.2, 0.05, 0.2] })
  })

  it('sends no track id or annotation field to the API (PR-1, PR-6)', async () => {
    const helmet = ds.findings.find(f => f.typeId === 'no_helmet')!
    const finding = { ...helmet, evidence: { ...helmet.evidence, syntheticSource: { video: 'helmet.mp4', startSeconds: 0, thumbnail: 'helmet_miniatura.jpg' } } }
    const copy = { ...ds, findings: [finding] }
    await alignSyntheticEvidence(copy, { sidecar: resolveIn(dir), media: mediaWith('helmet_miniatura.jpg') })
    const detail = findingDetail(copy, copy.findings[0]!)
    expect(detail.evidence.boxes.length).toBeGreaterThan(0)
    for (const box of detail.evidence.boxes) expect(Object.keys(box).sort()).toEqual(['bbox', 'label', 'ok'])
    expect(JSON.stringify(detail)).not.toMatch(/"P\d+"|track_id|sin_casco|helmet\.|syntheticSource/)
  })

  it('leaves no boxes if the thumbnail exists without annotations', async () => {
    const helmet = ds.findings.find(f => f.typeId === 'no_helmet')!
    const finding = { ...helmet, evidence: { ...helmet.evidence, syntheticSource: { video: 'nosidecar.mp4', startSeconds: 0, thumbnail: 'nosidecar_miniatura.jpg' } } }
    const copy = { ...ds, findings: [finding] }
    await alignSyntheticEvidence(copy, { sidecar: resolveIn(dir), media: mediaWith('nosidecar_miniatura.jpg') })
    expect(copy.findings[0]!.evidence.boxes).toEqual([])
  })

  it('ignores a source that is not an mp4 name', async () => {
    const helmet = ds.findings.find(f => f.typeId === 'no_helmet')!
    const finding = { ...helmet, evidence: { ...helmet.evidence, syntheticSource: { video: 'helmet.json', startSeconds: 0, thumbnail: 'helmet.json' } } }
    const copy = { ...ds, findings: [finding] }
    await alignSyntheticEvidence(copy, { sidecar: resolveIn(dir), media: mediaWith('helmet.json') })
    expect(copy.findings[0]!.evidence).toBe(finding.evidence)
  })
})
