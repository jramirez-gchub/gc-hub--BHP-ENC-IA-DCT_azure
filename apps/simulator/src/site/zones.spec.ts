import { describe, expect, it } from 'vitest'
import { plannedCameras } from '../faena/inventory.ts'
import { camerasCovering } from './zones.ts'

const SQUARE = (cx: number, cy: number): [number, number][] => [[cx - 5, cy - 5], [cx + 5, cy - 5], [cx + 5, cy + 5], [cx - 5, cy + 5]]

describe('camerasCovering', () => {
  const cameras = plannedCameras('P-01')

  it('lists the cameras whose range reaches the center of the zone, panoramic ones included', () => {
    // PAN-1 and PAN-2 reach 120 m, the PTZ cameras 60 m.
    expect(camerasCovering(cameras, SQUARE(0, 40))).toEqual(['p01-pan1', 'p01-pan2', 'p01-ptz1', 'p01-ptz2', 'p01-ptz3'])
    expect(camerasCovering(cameras, SQUARE(0, 100))).toEqual(['p01-pan1', 'p01-pan2'])
  })

  it('falls back to the panoramic cameras when nothing reaches the zone', () => {
    expect(camerasCovering(cameras, SQUARE(0, 500))).toEqual(['p01-pan1', 'p01-pan2'])
  })
})
