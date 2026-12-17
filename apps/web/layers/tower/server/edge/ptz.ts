// PTZ of a live edge (Fase 6): the command of P5 goes to the edge as a signed `ptz` command. The edge runs it
// through ONVIF and answers with the position it read back (GetStatus). The app shows that position.
import { z } from 'zod'
import type { PtzCommand } from '../../shared/tower'
import type { CommandIssuer } from './commands'
import { commandHttpError } from './commands'
import { requireEdgeCloud } from './cloud'
import { towerStore } from '../store/store'
import { liveCameraState, setLivePtzPosition } from './live'

/** A move ends within the ONVIF deadline of the edge (10 s). The app waits a little longer. */
export const PTZ_TIMEOUT_MS = 15_000
/** `statusMessage` of the 409 when the edge holds the PTZ (a calibration, or another movement). */
export const PTZ_BUSY = 'Camera busy'

const positionSchema = z.strictObject({ position: z.strictObject({ pan: z.number().min(-180).max(180), tilt: z.number().min(-90).max(90), zoom: z.number().min(1).max(40) }) })
const round1 = (n: number) => Math.round(n * 10) / 10

/** Contract position (pan -180 to 180) -> position of the app (pan 0 to 360, one decimal). */
export function toAppPosition(p: { pan: number, tilt: number, zoom: number }): { panDeg: number, tiltDeg: number, zoom: number } {
  return { panDeg: round1(((p.pan % 360) + 360) % 360), tiltDeg: round1(p.tilt), zoom: round1(p.zoom) }
}

/** 409 with the reason when the point has no link or the camera has no video. */
export function requireEdgeCameraAvailable(cameraId: string): void {
  const state = liveCameraState(towerStore(), cameraId)
  if (!state.available) throw createError({ statusCode: 409, statusMessage: 'Camera not available', data: { reason: state.reason } })
}

/** Sends one PTZ command and returns the position read back by the edge. Throws the HTTP error of a failure. */
export async function ptzOnEdge(cameraId: string, command: PtzCommand, issuer: CommandIssuer): Promise<{ panDeg: number, tiltDeg: number, zoom: number }> {
  const cloud = requireEdgeCloud()
  const result = await cloud.commander.send(cameraId.slice(0, 4), 'ptz', { cameraId, ...command }, issuer, null, PTZ_TIMEOUT_MS)
  if (!result.ok) {
    if (command.action === 'aim' && 'errorCode' in result && result.errorCode === 'not_found') {
      throw createError({ statusCode: 409, statusMessage: 'Camera not calibrated', data: { reason: 'Las cámaras no están calibradas. Un administrador debe ejecutar MLAC.' } })
    }
    if ('errorCode' in result && result.errorCode === 'busy') {
      throw createError({ statusCode: 409, statusMessage: PTZ_BUSY, data: { reason: 'La PTZ está ocupada: puede haber una calibración en curso. Espera a que termine.' } })
    }
    throw commandHttpError(result)
  }
  const parsed = positionSchema.safeParse(result.result)
  if (!parsed.success) throw createError({ statusCode: 502, statusMessage: 'Edge refused the command', data: { reason: 'El borde respondió una posición inválida.' } })
  const position = toAppPosition(parsed.data.position)
  setLivePtzPosition(towerStore(), cameraId, position)
  return position
}
