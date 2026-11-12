// PTZ control of the top camera (VIS-04). One user at a time, 300 s lock (mock mode: in memory).
import type { AuthContext } from '~~/server/utils/authz'
import type { PtzCommand, PtzState } from '../../shared/ola1'
import { PTZ_LOCK_SECONDS } from '../../shared/ola1'
import type { MockCamera } from './ola1-mock'
import { ola1State, userRef } from './ola1-mock'

type Ptz = NonNullable<MockCamera['ptz']>

export function requirePtz(camera: MockCamera): Ptz {
  if (!camera.ptz) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  return camera.ptz
}

function activeLock(cameraId: string) {
  const lock = ola1State().ptzLocks.get(cameraId)
  return lock && lock.expiresAt > Date.now() ? lock : undefined
}

export function ptzState(camera: MockCamera): PtzState {
  const ptz = requirePtz(camera)
  const lock = activeLock(camera.id)
  return {
    ...ptz,
    lockedBy: lock?.by ?? null,
    lockExpiresAt: lock ? new Date(lock.expiresAt).toISOString() : null,
    position: lock?.position ?? ptz.position,
  }
}

/** 423 with the lock owner if another user holds the camera (RH: "En uso por XX"). */
export function assertNotLockedByOther(camera: MockCamera, auth: AuthContext) {
  const lock = activeLock(camera.id)
  if (lock && lock.by.sub !== auth.user.sub) {
    throw createError({ statusCode: 423, statusMessage: 'Camera locked by another user', data: { lockedBy: lock.by, lockExpiresAt: new Date(lock.expiresAt).toISOString() } })
  }
  return lock
}

export function takeLock(camera: MockCamera, auth: AuthContext): PtzState {
  const ptz = requirePtz(camera)
  const current = assertNotLockedByOther(camera, auth)
  ola1State().ptzLocks.set(camera.id, {
    by: userRef(auth),
    expiresAt: Date.now() + PTZ_LOCK_SECONDS * 1000,
    position: current?.position ?? { ...ptz.position },
  })
  return ptzState(camera)
}

/** Releases the lock and sends the camera to the home preset (surveillance position). */
export function releaseLock(camera: MockCamera, auth: AuthContext): PtzState {
  requirePtz(camera)
  if (assertNotLockedByOther(camera, auth)) ola1State().ptzLocks.delete(camera.id)
  return ptzState(camera)
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

export function applyCommand(camera: MockCamera, auth: AuthContext, command: PtzCommand) {
  const ptz = requirePtz(camera)
  const lock = assertNotLockedByOther(camera, auth)
  if (!lock) throw createError({ statusCode: 409, statusMessage: 'Take control first' })
  const p = lock.position
  switch (command.action) {
    case 'move':
      p.panDeg = (((p.panDeg + command.panDelta) % 360) + 360) % 360
      p.tiltDeg = clamp(p.tiltDeg + command.tiltDelta, -90, 20)
      break
    case 'zoom':
      p.zoom = clamp(p.zoom + command.zoomDelta, 1, 30)
      break
    case 'preset': {
      if (!ptz.presets.some(preset => preset.id === command.presetId)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
      // Mock: each preset points to a fixed sector.
      p.panDeg = (ptz.position.panDeg + command.presetId * 40) % 360
      p.tiltDeg = -10
      p.zoom = 8
      break
    }
    case 'home':
      Object.assign(p, ptz.position)
      break
  }
  lock.expiresAt = Date.now() + PTZ_LOCK_SECONDS * 1000
}
