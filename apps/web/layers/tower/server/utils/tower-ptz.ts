// PTZ control (VIS-04). One user at a time, 300 s lock (user state, in memory). The camera moves only through the
// signed `ptz` command of its edge (server/edge/ptz.ts): without a live edge there is no move (503).
import type { InventoryCamera } from '@gchub/edge-contract'
import type { AuthContext } from '~~/server/utils/authz'
import { PTZ_LOCK_SECONDS } from '../../shared/tower'
import type { PtzState } from '../../shared/tower'
import type { TowerStore } from '../store/store'
import { towerState, userRef } from './tower-data'
import { ptzState, requirePtz, restPosition } from './tower-points'

function activeLock(cameraId: string) {
  const lock = towerState().ptzLocks.get(cameraId)
  return lock && lock.expiresAt > Date.now() ? lock : undefined
}

/** 423 with the lock owner if another user holds the camera (RH: "En uso por XX"). */
export function assertNotLockedByOther(camera: InventoryCamera, auth: AuthContext) {
  const lock = activeLock(camera.cameraId)
  if (lock && lock.by.sub !== auth.user.sub) {
    throw createError({ statusCode: 423, statusMessage: 'Camera locked by another user', data: { lockedBy: lock.by, lockExpiresAt: new Date(lock.expiresAt).toISOString() } })
  }
  return lock
}

export function takeLock(ds: TowerStore, camera: InventoryCamera, auth: AuthContext): PtzState {
  requirePtz(camera)
  const current = assertNotLockedByOther(camera, auth)
  towerState().ptzLocks.set(camera.cameraId, {
    by: userRef(auth),
    expiresAt: Date.now() + PTZ_LOCK_SECONDS * 1000,
    position: current?.position ?? { ...restPosition(ds, camera) },
  })
  return ptzState(ds, camera)
}

/** Releases the lock. The edge sends the camera to its home preset (surveillance position). */
export function releaseLock(ds: TowerStore, camera: InventoryCamera, auth: AuthContext): PtzState {
  requirePtz(camera)
  if (assertNotLockedByOther(camera, auth)) towerState().ptzLocks.delete(camera.cameraId)
  return ptzState(ds, camera)
}

/** The lock of this user: 423 if another user has it, 409 without control. */
export function requireOwnLock(camera: InventoryCamera, auth: AuthContext) {
  requirePtz(camera)
  const lock = assertNotLockedByOther(camera, auth)
  if (!lock) throw createError({ statusCode: 409, statusMessage: 'Take control first', data: { reason: 'Toma el control antes de mover la cámara.' } })
  return lock
}

/** The position the edge read back after a command. The command also extends the lock. */
export function setLockPosition(camera: InventoryCamera, auth: AuthContext, position: { panDeg: number, tiltDeg: number, zoom: number }): void {
  const lock = requireOwnLock(camera, auth)
  lock.position = { ...position }
  lock.expiresAt = Date.now() + PTZ_LOCK_SECONDS * 1000
}
