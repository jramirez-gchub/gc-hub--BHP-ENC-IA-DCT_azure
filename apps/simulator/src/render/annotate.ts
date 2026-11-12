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
  const { width, height, ids } = target
  let nTouched = 0
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const id = ids[i]
      if (id === 0) continue
      const o = id * 5
      if (acc[o + 4] === 0) {
        touched[nTouched++] = id
        acc[o] = x; acc[o + 1] = y; acc[o + 2] = x; acc[o + 3] = y
      } else {
        if (x < acc[o]) acc[o] = x
        if (x > acc[o + 2]) acc[o + 2] = x
        acc[o + 3] = y
      }
      acc[o + 4]++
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
