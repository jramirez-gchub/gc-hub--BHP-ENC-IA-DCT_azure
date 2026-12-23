/** User actions that several views share. Every call reports an error as a Spanish message. */
import { api, errorText } from './api.js'
import { toast } from './dom.js'
import { store, select, arm } from './store.js'

/**
 * Runs an API call and shows a message when it fails. Resolves to true on success.
 * @param {() => Promise<unknown>} fn
 */
export async function attempt(fn) {
  try {
    await fn()
    return true
  }
  catch (error) {
    toast(errorText(error))
    return false
  }
}

/** Default values of a camera that the user adds on the map. */
export function newCameraConfig(x, y) {
  const existing = new Set((store.state?.world.cameras ?? []).map(c => c.id))
  let n = 1
  while (existing.has(`sim-cam-${n}`)) n++
  return {
    id: `sim-cam-${n}`,
    label: `CAM ${n}`,
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    height: 6,
    pan: 0,
    tilt: 20,
    hfov: 60,
    limits: { panMin: -180, panMax: 180, tiltMin: -10, tiltMax: 90, hfovMin: 5, hfovMax: 110 },
    maxSpeed: { pan: 40, tilt: 20, zoom: 15 },
  }
}

export async function addCameraAt(x, y) {
  const config = newCameraConfig(x, y)
  arm(null)
  if (await attempt(() => api.addCamera(config))) {
    // The next state event brings the camera. Select it right away.
    select({ kind: 'camera', id: config.id })
  }
}

/**
 * Executes the pending map action at a world point.
 * @param {number} x
 * @param {number} y
 */
export async function runArmed(x, y) {
  const armed = store.armed
  if (!armed) return
  if (armed.type === 'add-camera') {
    await addCameraAt(x, y)
    return
  }
  arm(null)
  await attempt(() => (armed.kind === 'person' ? api.personGoto(armed.id, x, y) : api.vehicleGoto(armed.id, x, y)))
}
