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
  /** `panorama`: two pinhole halves of hfov / 2 (see `panoramaViews`). Absent or `pinhole`: one pinhole view. */
  readonly projection?: 'pinhole' | 'panorama'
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

/** One rectilinear half of a panorama: its view and the column range [x0, x0 + width) it fills in the full image. */
export interface PanoramaHalf {
  readonly view: CameraView
  readonly x0: number
  readonly width: number
}

/**
 * Splits a `panorama` camera into 2 pinhole views of hfov / 2, yawed -hfov / 4 (left half) and +hfov / 4 (right
 * half) from the camera pan, with the tilt unchanged. The halves touch at the bearing of the camera pan, so there
 * is no gap or overlap on the horizon row. With a tilt, the seam leans a little toward the top and bottom rows:
 * the views keep no roll (the rasterizer needs it), so mount a panorama camera with a small tilt.
 */
export function panoramaViews(pose: CameraPose, width: number, height: number): [PanoramaHalf, PanoramaHalf] {
  const left = Math.ceil(width / 2)
  const half = pose.hfov / 2
  const shift = pose.hfov / 4
  return [
    { view: cameraView({ ...pose, pan: pose.pan - shift, hfov: half }, left, height), x0: 0, width: left },
    { view: cameraView({ ...pose, pan: pose.pan + shift, hfov: half }, width - left, height), x0: left, width: width - left },
  ]
}

/** Projects a world point with the half of the panorama that holds its bearing. Returns full-image pixels. */
export function projectPanorama(pose: CameraPose, width: number, height: number, x: number, y: number, z: number): ScreenPoint | null {
  const halves = panoramaViews(pose, width, height)
  // Bearing of the point relative to the pan, degrees in (-180, 180]. Negative: left half.
  let d = (Math.atan2(x - pose.x, y - pose.y) / D2R) - pose.pan
  d = ((((d + 180) % 360) + 360) % 360) - 180
  const h = d < 0 ? halves[0] : halves[1]
  const p = projectPoint(h.view, x, y, z)
  return p === null ? null : { sx: p.sx + h.x0, sy: p.sy, depth: p.depth }
}

/** Projects a world point with the projection of the pose. */
export function projectWithPose(pose: CameraPose, width: number, height: number, x: number, y: number, z: number): ScreenPoint | null {
  return pose.projection === 'panorama'
    ? projectPanorama(pose, width, height, x, y, z)
    : projectPoint(cameraView(pose, width, height), x, y, z)
}
