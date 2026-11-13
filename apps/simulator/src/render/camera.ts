/** Pinhole camera with pan, tilt and horizontal field of view. No roll. Square pixels. */

const D2R = Math.PI / 180

/** Faces closer than this (meters, along the view axis) are clipped. */
export const NEAR_PLANE = 0.2

export interface CameraPose {
  readonly x: number
  readonly y: number
  /** Height of the lens above the ground, meters. */
  readonly height: number
  /** Degrees, 0 = north, clockwise. */
  readonly pan: number
  /** Degrees, positive looks down. */
  readonly tilt: number
  /** Horizontal field of view, degrees. */
  readonly hfov: number
}

export interface CameraView {
  readonly px: number; readonly py: number; readonly pz: number
  /** Right, up and forward unit vectors. */
  readonly rx: number; readonly ry: number; readonly rz: number
  readonly ux: number; readonly uy: number; readonly uz: number
  readonly fx: number; readonly fy: number; readonly fz: number
  /** Focal length in pixels. */
  readonly focal: number
  readonly cx: number
  readonly cy: number
  readonly width: number
  readonly height: number
  /** Screen row of the horizon (can be outside the image). */
  readonly horizonY: number
}

export function cameraView(pose: CameraPose, width: number, height: number): CameraView {
  const yaw = pose.pan * D2R
  const p = pose.tilt * D2R
  const c = Math.cos(p), s = Math.sin(p)
  const f0x = Math.sin(yaw), f0y = Math.cos(yaw)
  const focal = width / 2 / Math.tan((pose.hfov * D2R) / 2)
  const cy = height / 2
  return {
    px: pose.x, py: pose.y, pz: pose.height,
    rx: Math.cos(yaw), ry: -Math.sin(yaw), rz: 0,
    ux: f0x * s, uy: f0y * s, uz: c,
    fx: f0x * c, fy: f0y * c, fz: -s,
    focal,
    cx: width / 2,
    cy,
    width,
    height,
    horizonY: cy - focal * Math.tan(p),
  }
}

export interface ScreenPoint {
  /** Pixel coordinates; pixel (i, j) covers [i, i + 1) x [j, j + 1). */
  readonly sx: number
  readonly sy: number
  /** Distance along the view axis, meters. */
  readonly depth: number
}

/** Projects a world point. Returns null when the point is closer than the near plane or behind the camera. */
export function projectPoint(view: CameraView, x: number, y: number, z: number): ScreenPoint | null {
  const dx = x - view.px, dy = y - view.py, dz = z - view.pz
  const depth = dx * view.fx + dy * view.fy + dz * view.fz
  if (depth < NEAR_PLANE) return null
  const cx = dx * view.rx + dy * view.ry + dz * view.rz
  const cy = dx * view.ux + dy * view.uy + dz * view.uz
  return { sx: view.cx + (view.focal * cx) / depth, sy: view.cy - (view.focal * cy) / depth, depth }
}
