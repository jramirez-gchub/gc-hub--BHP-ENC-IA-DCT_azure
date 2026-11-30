/**
 * Conversion between the ONVIF generic PTZ space of a camera and the units of the edge contract
 * (pan in degrees; tilt as elevation in degrees, POSITIVE UP like ONVIF and like the app's `tiltDeg`;
 * zoom as a magnification 1..40). The simulated world uses the opposite sign (tilt positive down): the ONVIF
 * device converts it, so nothing here depends on the world.
 * The edge learns the degree ranges from the camera: the standard `SphericalPositionSpaceDegrees` space
 * (pan, elevation positive up) and the field-of-view space of the simulated device. Pure functions.
 */
import type { PtzSpaceRange } from './client.ts'

export const DEGREES_SPACE = 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/SphericalPositionSpaceDegrees'
export const FOV_SPACE = 'urn:gchub:sim:tptz:ZoomSpaces:FieldOfViewDegrees'

export interface Calibration {
  pan: [number, number]
  /** Elevation in degrees, positive up (ONVIF). The contract tilt uses the same sign. */
  elevation: [number, number]
  /** Horizontal field of view in degrees: [narrowest, widest]. */
  fov: [number, number]
  /** False when the camera did not advertise the degree spaces and the defaults are in use. */
  fromDevice: boolean
}

export const DEFAULT_CALIBRATION: Calibration = { pan: [-180, 180], elevation: [-90, 90], fov: [2, 60], fromDevice: false }

export interface ContractPose {
  pan: number
  tilt: number
  hfov: number
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const round = (v: number): number => Math.round(v * 100) / 100

export function calibrationFromSpaces(spaces: readonly PtzSpaceRange[]): Calibration {
  const pt = spaces.find(s => s.name === 'absolutePanTiltPositionSpace' && s.uri === DEGREES_SPACE)
  const fov = spaces.find(s => s.name === 'absoluteZoomPositionSpace' && s.uri === FOV_SPACE)
  if (pt?.x == null || pt.y == null || fov?.x == null) return DEFAULT_CALIBRATION
  return { pan: [pt.x.min, pt.x.max], elevation: [pt.y.min, pt.y.max], fov: [fov.x.min, fov.x.max], fromDevice: true }
}

function fromUnit(unit: number, [lo, hi]: [number, number]): number {
  return lo + ((clamp(unit, -1, 1) + 1) / 2) * (hi - lo)
}

function toUnit(value: number, [lo, hi]: [number, number]): number {
  return hi === lo ? 0 : clamp(((value - lo) / (hi - lo)) * 2 - 1, -1, 1)
}

export function genericToContract(position: { x: number, y: number, zoom: number }, c: Calibration): ContractPose {
  const [fovMin, fovMax] = c.fov
  return {
    pan: fromUnit(position.x, c.pan),
    tilt: fromUnit(position.y, c.elevation),
    hfov: fovMax - clamp(position.zoom, 0, 1) * (fovMax - fovMin),
  }
}

export function contractToGeneric(pose: ContractPose, c: Calibration): { x: number, y: number, zoom: number } {
  const [fovMin, fovMax] = c.fov
  return {
    x: toUnit(pose.pan, c.pan),
    y: toUnit(pose.tilt, c.elevation),
    zoom: fovMax === fovMin ? 0 : clamp((fovMax - pose.hfov) / (fovMax - fovMin), 0, 1),
  }
}

/** Limits of the pose in contract units. */
export function clampPose(pose: ContractPose, c: Calibration): ContractPose {
  return {
    pan: clamp(pose.pan, c.pan[0], c.pan[1]),
    tilt: clamp(pose.tilt, c.elevation[0], c.elevation[1]),
    hfov: clamp(pose.hfov, c.fov[0], c.fov[1]),
  }
}

/** Position of the `ptz` command response (contract ranges, 2 decimals). */
export function contractPosition(pose: ContractPose, c: Calibration): { pan: number, tilt: number, zoom: number } {
  return {
    pan: round(clamp(pose.pan, -180, 180)),
    tilt: round(clamp(pose.tilt, -90, 90)),
    zoom: round(clamp(c.fov[1] / pose.hfov, 1, 40)),
  }
}
