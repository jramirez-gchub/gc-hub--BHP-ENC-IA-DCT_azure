// Draws the watermarked evidence file in the browser (ADR 0021). The layout is pure and tested
// (shared/tower-evidence.ts). This file only paints it on a canvas.
// - The image comes from the app's own origin as bytes: `createImageBitmap(blob)` never taints the canvas and needs
//   no `img-src` entry in the CSP (no `blob:` image).
// - The file leaves with `canvas.toBlob` and an `<a download>` (downloadBlob): a download, not a navigation.
import type { FindingDetail } from '../../shared/tower'
import type { ExportLayout, ExportTexts, Rect, TextItem } from '../../shared/tower-evidence'
import { EXPORT_COLORS, exportFonts, exportLayout, LOGO } from '../../shared/tower-evidence'

/** JPEG: the evidence is a JPEG photo. Quality 0.92 keeps the watermark text legible; a PNG of a photo is several times larger. */
const FILE_TYPE = 'image/jpeg'
const FILE_QUALITY = 0.92
/** Longest wait for the fonts. Jost is self-hosted, so it is normally ready at once. */
const FONT_WAIT_MS = 3000

/** Waits for Jost in every size of the file. Without it, the canvas would draw with a fallback font. */
export async function waitForExportFonts(imageWidth: number): Promise<void> {
  if (!('fonts' in document)) return
  const load = Promise.all(exportFonts(imageWidth).map(f => document.fonts.load(f, 'GC-HUB ÁÉÍÓÚÑáéíóúñ·0123456789')))
  await Promise.race([load, new Promise(resolve => setTimeout(resolve, FONT_WAIT_MS))])
  await document.fonts.ready
}

type Ctx = CanvasRenderingContext2D & { letterSpacing?: string }

function setSpacing(ctx: Ctx, px: number) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`
}

function fillRect(ctx: Ctx, r: Rect, color: string) {
  ctx.fillStyle = color
  ctx.fillRect(r.x, r.y, r.w, r.h)
}

function fillText(ctx: Ctx, t: TextItem) {
  ctx.font = t.font
  ctx.fillStyle = t.color
  ctx.textAlign = t.align
  ctx.textBaseline = 'middle'
  if (t.maxWidth !== undefined) ctx.fillText(t.text, t.x, t.y, Math.max(1, t.maxWidth))
  else ctx.fillText(t.text, t.x, t.y)
}

function drawLogo(ctx: Ctx, logo: ExportLayout['footer']['logo']) {
  ctx.save()
  ctx.translate(logo.x, logo.y)
  ctx.scale(logo.scale, logo.scale)
  ctx.lineJoin = 'miter'
  ctx.strokeStyle = EXPORT_COLORS.logoArc
  ctx.lineWidth = LOGO.arcWidth
  for (const d of LOGO.arcs) ctx.stroke(new Path2D(d))
  ctx.fillStyle = EXPORT_COLORS.logoDisc
  ctx.beginPath()
  ctx.arc(LOGO.disc.cx, LOGO.disc.cy, LOGO.disc.r, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = EXPORT_COLORS.logoLetters
  ctx.lineWidth = LOGO.lettersWidth
  ctx.lineJoin = 'round'
  ctx.stroke(new Path2D(LOGO.letters))
  ctx.restore()
}

function paint(ctx: Ctx, image: ImageBitmap, l: ExportLayout) {
  ctx.drawImage(image, l.image.x, l.image.y, l.image.w, l.image.h)

  for (const b of l.boxes) {
    ctx.save()
    ctx.strokeStyle = b.color
    ctx.lineWidth = b.lineWidth
    ctx.setLineDash(b.dash)
    ctx.strokeRect(b.stroke.x, b.stroke.y, b.stroke.w, b.stroke.h)
    ctx.restore()
    if (b.label) {
      fillRect(ctx, b.label.rect, b.color)
      setSpacing(ctx, 0)
      fillText(ctx, b.label.text)
    }
  }

  // Watermark: on the image only, never on the footer band.
  const w = l.watermark
  ctx.save()
  ctx.beginPath()
  ctx.rect(w.clip.x, w.clip.y, w.clip.w, w.clip.h)
  ctx.clip()
  ctx.translate(w.centre.x, w.centre.y)
  ctx.rotate(w.angle)
  ctx.globalAlpha = w.alpha
  ctx.fillStyle = w.color
  ctx.font = w.font
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  setSpacing(ctx, w.letterSpacing)
  for (const line of w.lines) ctx.fillText(line.text, line.x, line.y)
  ctx.restore()
  setSpacing(ctx, 0)

  fillRect(ctx, l.footer.band, l.footer.color)
  fillRect(ctx, l.footer.rule, l.footer.ruleColor)
  drawLogo(ctx, l.footer.logo)
  for (const t of l.footer.texts) fillText(ctx, t)
}

/** Draws the file and returns it as a JPEG blob. Throws when the browser cannot draw it. */
export async function renderEvidenceExport(image: ImageBitmap, boxes: FindingDetail['evidence']['boxes'], texts: ExportTexts): Promise<Blob> {
  await waitForExportFonts(image.width)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d') as Ctx | null
  if (!ctx) throw new Error('canvas 2d context not available')
  const measure = (text: string, font: string, spacing: number) => {
    ctx.font = font
    setSpacing(ctx, spacing)
    const width = ctx.measureText(text).width
    setSpacing(ctx, 0)
    return width
  }
  const layout = exportLayout(image.width, image.height, boxes, texts, measure)
  canvas.width = Math.round(layout.width)
  canvas.height = Math.round(layout.height)
  paint(ctx, image, layout)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, FILE_TYPE, FILE_QUALITY))
  if (!blob) throw new Error('canvas export failed')
  return blob
}
