/**
 * Mapping between the ONVIF PTZ spaces and the world camera. Pure functions.
 *
 * Generic position space: pan x in [-1, 1] over [panMin, panMax]; tilt y in [-1, 1] where +1 looks up
 * (ONVIF convention) = tiltMin of the world (world tilt is positive down); zoom in [0, 1] over the field of
 * view: 0 = hfovMax (wide), 1 = hfovMin (narrowest).
 * Degree spaces (also advertised): pan in degrees, tilt as elevation in degrees (positive up = -world tilt),
 * and zoom as the horizontal field of view in degrees (vendor space of this simulator).
 * Velocities in [-1, 1] go to the normalized velocities of the world (+y up, +zoom narrows the view).
 */
import type { CameraLimits } from '../scenario/schema.ts'

export const SPACES = {
  absPanTiltGeneric: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace',
  absPanTiltDegrees: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/SphericalPositionSpaceDegrees',
  absZoomGeneric: 'http://www.onvif.org/ver10/tptz/ZoomSpaces/PositionGenericSpace',
  /** Vendor space of this simulator: horizontal field of view in degrees. */
  absZoomFovDegrees: 'urn:gchub:sim:tptz:ZoomSpaces:FieldOfViewDegrees',
  relPanTiltGeneric: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/TranslationGenericSpace',
  relZoomGeneric: 'http://www.onvif.org/ver10/tptz/ZoomSpaces/TranslationGenericSpace',
  velPanTiltGeneric: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/VelocityGenericSpace',
  velZoomGeneric: 'http://www.onvif.org/ver10/tptz/ZoomSpaces/VelocityGenericSpace',
  speedPanTiltGeneric: 'http://www.onvif.org/ver10/tptz/PanTiltSpaces/GenericSpeedSpace',
  speedZoomGeneric: 'http://www.onvif.org/ver10/tptz/ZoomSpaces/ZoomGenericSpeedSpace',
} as const

export interface Pose {
  pan: number
  tilt: number
  hfov: number
}

export interface GenericPosition {
  x: number
  y: number
  zoom: number
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** Linear map of `value` in [lo, hi] to [-1, 1]. A zero-width range maps to 0. */
function toUnit(value: number, lo: number, hi: number): number {
  return hi === lo ? 0 : clamp(((value - lo) / (hi - lo)) * 2 - 1, -1, 1)
}

function fromUnit(unit: number, lo: number, hi: number): number {
  return lo + ((clamp(unit, -1, 1) + 1) / 2) * (hi - lo)
}

export function poseToGeneric(pose: Pose, limits: CameraLimits): GenericPosition {
  return {
    x: toUnit(pose.pan, limits.panMin, limits.panMax),
    y: -toUnit(pose.tilt, limits.tiltMin, limits.tiltMax),
    zoom: limits.hfovMax === limits.hfovMin ? 0 : clamp((limits.hfovMax - pose.hfov) / (limits.hfovMax - limits.hfovMin), 0, 1),
  }
}

export function genericToPose(position: GenericPosition, limits: CameraLimits): Pose {
  return {
    pan: fromUnit(position.x, limits.panMin, limits.panMax),
    tilt: fromUnit(-position.y, limits.tiltMin, limits.tiltMax),
    hfov: limits.hfovMax - clamp(position.zoom, 0, 1) * (limits.hfovMax - limits.hfovMin),
  }
}

/** Ranges of the degree spaces of one camera, as the device advertises them. */
export function degreeRanges(limits: CameraLimits): { pan: [number, number], elevation: [number, number], fov: [number, number] } {
  return {
    pan: [limits.panMin, limits.panMax],
    elevation: [-limits.tiltMax, -limits.tiltMin],
    fov: [limits.hfovMin, limits.hfovMax],
  }
}

/** Generic translation (same units as the position space) to a target pose. */
export function translate(pose: Pose, delta: Partial<GenericPosition>, limits: CameraLimits): Pose {
  const current = poseToGeneric(pose, limits)
  return genericToPose({
    x: clamp(current.x + (delta.x ?? 0), -1, 1),
    y: clamp(current.y + (delta.y ?? 0), -1, 1),
    zoom: clamp(current.zoom + (delta.zoom ?? 0), 0, 1),
  }, limits)
}

/** ONVIF velocities to the normalized world velocities. */
export function velocityToWorld(v: { x?: number, y?: number, zoom?: number }): { panVel: number, tiltVel: number, zoomVel: number } {
  return { panVel: v.x ?? 0, tiltVel: -(v.y ?? 0), zoomVel: v.zoom ?? 0 }
}
