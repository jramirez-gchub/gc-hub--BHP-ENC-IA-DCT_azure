import { CAMERA_ID as CONTRACT_CAMERA_ID } from '@gchub/edge-contract'
import { describe, expect, it } from 'vitest'
import { CAMERA_ID, cameraIdParamsSchema } from './tower'

describe('camera id of the app and of the edge contract', () => {
  it('uses the same regex as @gchub/edge-contract', () => {
    expect(CAMERA_ID.source).toBe(CONTRACT_CAMERA_ID.source)
  })

  it('accepts the role codes and refuses the ids of the old layout', () => {
    for (const id of ['P-01-PAN-1', 'P-01-PAN-2', 'P-12-PTZ-8']) expect(cameraIdParamsSchema.safeParse({ id }).success, id).toBe(true)
    for (const id of ['P-01-TOP', 'P-01-PTZ-0', 'P-01-PTZ-9', 'P-01-PAN', 'P-1-PTZ-1']) expect(cameraIdParamsSchema.safeParse({ id }).success, id).toBe(false)
  })
})
