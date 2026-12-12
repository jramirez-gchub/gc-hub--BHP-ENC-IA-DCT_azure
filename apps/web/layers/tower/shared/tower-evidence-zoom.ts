/**
 * Zoom and pan of the enlarged evidence image (P2-3). Pure math, no DOM.
 * The viewport is the frame on the screen. The image is `scale` times the viewport. `x` and `y` are the position of
 * the top-left corner of the image, in fractions of the viewport: 0 at scale 1, never positive, never below
 * `1 - scale` (the image always covers the viewport).
 * The zoom only enlarges the pixels of the anonymized image: it gives no detail that the image does not have.
 */
export interface ZoomState { scale: number, x: number, y: number }

export const ZOOM_MIN = 1
export const ZOOM_MAX = 8
/** Factor of one step of the buttons and of the keys. */
export const ZOOM_STEP = 1.5
/** Share of the viewport that the larger side of a box takes after `focusOn`. */
export const FOCUS_SHARE = 0.25
/** Scale of a double click on an image that is not enlarged. */
export const DOUBLE_CLICK_SCALE = 3

export const ZOOM_RESET: Readonly<ZoomState> = Object.freeze({ scale: 1, x: 0, y: 0 })

const finite = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback)
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/** A valid state: scale inside the limits, the image covers the viewport. A value that is not a number gives the reset value. */
export function clampZoom(state: ZoomState): ZoomState {
  const scale = clamp(finite(state.scale, 1), ZOOM_MIN, ZOOM_MAX)
  // `+ 0`: never a negative zero in the style of the element.
  return { scale, x: clamp(finite(state.x, 0), 1 - scale, 0) + 0, y: clamp(finite(state.y, 0), 1 - scale, 0) + 0 }
}

/**
 * Changes the scale and keeps in place the point of the image under (px, py), fractions of the viewport.
 * Default: the centre of the viewport.
 */
export function zoomAt(state: ZoomState, scale: number, px = 0.5, py = 0.5): ZoomState {
  const from = clampZoom(state)
  const next = clamp(finite(scale, from.scale), ZOOM_MIN, ZOOM_MAX)
  const u = (clamp(finite(px, 0.5), 0, 1) - from.x) / from.scale
  const v = (clamp(finite(py, 0.5), 0, 1) - from.y) / from.scale
  return clampZoom({ scale: next, x: clamp(finite(px, 0.5), 0, 1) - u * next, y: clamp(finite(py, 0.5), 0, 1) - v * next })
}

/** Moves the image by (dx, dy), fractions of the viewport. */
export function panBy(state: ZoomState, dx: number, dy: number): ZoomState {
  const from = clampZoom(state)
  return clampZoom({ scale: from.scale, x: from.x + finite(dx, 0), y: from.y + finite(dy, 0) })
}

/**
 * The state that shows a box (`[x, y, w, h]`, fractions of the image) at the centre of the viewport, with its larger
 * side at `FOCUS_SHARE` of the viewport. A box near an edge is as close to the centre as the image allows.
 */
export function focusOn(bbox: readonly [number, number, number, number]): ZoomState {
  const [x, y, w, h] = bbox.map(v => clamp(finite(v, 0), 0, 1)) as [number, number, number, number]
  const side = Math.max(w, h)
  const scale = side > 0 ? clamp(FOCUS_SHARE / side, ZOOM_MIN, ZOOM_MAX) : ZOOM_MAX
  return clampZoom({ scale, x: 0.5 - (x + w / 2) * scale, y: 0.5 - (y + h / 2) * scale })
}

/** "150 %" for the label of the zoom level. */
export const zoomPercent = (state: ZoomState): string => `${Math.round(clampZoom(state).scale * 100)} %`
