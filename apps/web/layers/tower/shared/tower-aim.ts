// Click on the panoramic image -> point of the camera frame (0 to 1, origin top left) for `ptz aim`.

/**
 * `offsetX`/`offsetY` are relative to the element that shows the media. The media keeps its aspect ratio:
 * `cover` crops it, `contain` leaves bars. `null` when the click is on a bar or a size is not known yet.
 */
export function framePoint(
  click: { offsetX: number, offsetY: number },
  box: { width: number, height: number },
  media: { width: number, height: number },
  fit: 'cover' | 'contain',
): { x: number, y: number } | null {
  if (!(box.width > 0 && box.height > 0 && media.width > 0 && media.height > 0)) return null
  const scale = (fit === 'cover' ? Math.max : Math.min)(box.width / media.width, box.height / media.height)
  const width = media.width * scale
  const height = media.height * scale
  const x = (click.offsetX - (box.width - width) / 2) / width
  const y = (click.offsetY - (box.height - height) / 2) / height
  if (x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x: Math.round(x * 10_000) / 10_000, y: Math.round(y * 10_000) / 10_000 }
}
