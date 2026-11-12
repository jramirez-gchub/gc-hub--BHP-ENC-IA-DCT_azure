/** Ground truth from the id buffer: bounding box and visible pixels of every actor, occlusion included. */
import type { RenderTarget } from './target.ts'

export interface Annotation {
  /** Actor id (person or vehicle). */
  id: number
  /** Pixel box [x, y, width, height] of the visible pixels. */
  bbox: [number, number, number, number]
  /** Number of pixels where the actor is the nearest surface. */
  visiblePx: number
}

const ID_SLOTS = 65536
// minX, minY, maxX, maxY, count per id. Reused between calls; only touched slots are reset.
const acc = new Int32Array(ID_SLOTS * 5)
const touched = new Uint16Array(ID_SLOTS)

/** Returns one entry per actor with at least one visible pixel, sorted by id. An actor fully hidden is absent. */
export function annotate(target: RenderTarget): Annotation[] {
  const { width, height, ids, idBox } = target
  // The renderer keeps the box of the non-zero ids: scan only that box.
  const known = idBox[0] === 1
  const x0 = known ? Math.max(0, idBox[1]) : 0, x1 = known ? Math.min(width - 1, idBox[3]) : width - 1
  const y0 = known ? Math.max(0, idBox[2]) : 0, y1 = known ? Math.min(height - 1, idBox[4]) : height - 1
  let nTouched = 0
  for (let y = y0; y <= y1; y++) {
    const rowEnd = y * width + x1
    for (let i = y * width + x0; i <= rowEnd; i++) {
      const id = ids[i]
      if (id === 0) continue
      // A run of pixels of the same actor counts at once.
      let j = i
      while (j < rowEnd && ids[j + 1] === id) j++
      const xa = i - y * width, xb = j - y * width
      const o = id * 5
      if (acc[o + 4] === 0) {
        touched[nTouched++] = id
        acc[o] = xa; acc[o + 1] = y; acc[o + 2] = xb; acc[o + 3] = y
      } else {
        if (xa < acc[o]) acc[o] = xa
        if (xb > acc[o + 2]) acc[o + 2] = xb
        acc[o + 3] = y
      }
      acc[o + 4] += j - i + 1
      i = j
    }
  }
  const out: Annotation[] = []
  for (let k = 0; k < nTouched; k++) {
    const id = touched[k]
    const o = id * 5
    out.push({ id, bbox: [acc[o], acc[o + 1], acc[o + 2] - acc[o] + 1, acc[o + 3] - acc[o + 1] + 1], visiblePx: acc[o + 4] })
    acc[o + 4] = 0
  }
  out.sort((a, b) => a.id - b.id)
  return out
}
