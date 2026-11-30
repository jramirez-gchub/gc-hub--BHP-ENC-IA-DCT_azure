// Evidence of a finding: states of the viewer and the watermarked export file (ADR 0021).
// Pure code: the server uses the id and the role label (the verification code is server-only: tower-export-code.ts); the browser uses the texts and the layout to draw the file
// with a canvas (app/utils/tower-evidence-export.ts). The canvas drawing itself is not unit tested; this layout is.
import type { FindingDetail } from './tower'
import { TIME_ZONE } from './tower'

type Box = FindingDetail['evidence']['boxes'][number]

// ---------------------------------------------------------------- export id, file name, role

/** `EXP-2026-000123`. The sequence restarts every year (local year of the site, FD-5). */
export function formatExportId(year: number, sequence: number): string {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new RangeError('year')
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999_999_999) throw new RangeError('sequence')
  return `EXP-${year}-${String(sequence).padStart(6, '0')}`
}

/** Local year (America/Santiago) of a time in ms. */
export function localYear(ms: number): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, year: 'numeric' }).format(new Date(ms)))
}

/** `GC-HUB_H-02900_EXP-2026-000123.jpg`. */
export function exportFileName(findingCode: string, exportId: string): string {
  return `GC-HUB_${findingCode}_${exportId}.jpg`
}

const ROLE_ORDER = [['admin', 'Administrador'], ['analyst', 'Analista'], ['viewer', 'Lector']] as const

/** Label of the highest role of the user. The file shows the role, never the name of the person (PR-1). */
export function exporterRoleLabel(roles: readonly string[]): string {
  return ROLE_ORDER.find(([role]) => roles.includes(role))?.[1] ?? 'Sin rol'
}

// ---------------------------------------------------------------- texts of the file

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** `13 nov 2026, 15:49:12` in America/Santiago. Built from numeric parts, so it does not depend on the ICU locale data. */
export function fmtExportDate(iso: string, withSeconds = true): string {
  const p = Object.fromEntries(parts.formatToParts(new Date(iso)).map(x => [x.type, x.value]))
  const time = withSeconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}, ${time}`
}

export interface ExportTextInput {
  finding: Pick<FindingDetail, 'code' | 'typeLabel' | 'pointId' | 'pointName' | 'zoneName' | 'capturedAt'>
  exportId: string
  /** Code of the server (HMAC). The file prints it next to the id: an auditor compares it with the audit entry. */
  verificationCode: string
  exporterRole: string
  exportedAt: string
}

export interface ExportTexts {
  /** One repetition of the diagonal watermark, with its trailing separator. It has the id and the code too. */
  watermarkUnit: string
  title: string
  capture: string
  /** Right column of the band, line 1: export id and verification code. */
  exportLine: string
  /** Right column, line 2: role label and export time. */
  exporterLine: string
  /** Right column, line 3. */
  usage: string
}

/** Texts of the file (design `EvidenciaExportada`). No name of a person: the role only (PR-1, PR-6). */
export function exportTexts({ finding, exportId, verificationCode, exporterRole, exportedAt }: ExportTextInput): ExportTexts {
  const pointName = finding.pointName.replaceAll(' · ', ', ')
  return {
    watermarkUnit: `GC-HUB · USO PREVENTIVO · ${exportId} · ${verificationCode} · `,
    title: `${finding.code} · ${finding.typeLabel} · ${finding.pointId} ${pointName} · Zona ${finding.zoneName.replace(/^Z-/, '')}`,
    capture: `Captura: ${fmtExportDate(finding.capturedAt)} · Imagen anonimizada en el origen`,
    exportLine: `Exportación ${exportId} · verificación ${verificationCode}`,
    exporterLine: `Rol ${exporterRole} · ${fmtExportDate(exportedAt, false)}`,
    usage: 'Uso preventivo. No disciplinario. · Motivo en la auditoría',
  }
}

// ---------------------------------------------------------------- layout of the file

/** Fixed colors of the file (dark theme of the brand). The file does not follow the theme of the screen. */
export const EXPORT_COLORS = {
  band: '#0B1320',
  rule: '#2F7BD9',
  text: '#E8EEF6',
  muted: '#9AA9BC',
  watermark: '#FFFFFF',
  watermarkAlpha: 0.2,
  person: '#F0766B',
  vehicle: '#6FA0F0',
  labelText: '#0B1320',
  logoArc: '#9FB0C3',
  logoDisc: '#2F7BD9',
  logoLetters: '#FFFFFF',
} as const

/** Isotype of `app/components/AppLogo.vue` (variant `mark`, view box 158 × 110). A test checks that both match. */
export const LOGO = {
  width: 158,
  height: 110,
  arcs: ['M56 8A47 47 0 0 0 9 55A47 47 0 0 0 56 102', 'M51.5 27V106.5', 'M118 8A47 47 0 0 0 71 55A47 47 0 0 0 118 102'],
  arcWidth: 9,
  disc: { cx: 120, cy: 55, r: 33 },
  letters: 'M102 48V62M110 48V62M102 55H110M116 48V60.4H124V48M130 49.6H137.5V60.4H130ZM130 55H137.5',
  lettersWidth: 3.2,
} as const

const FONT_FAMILY = '"Jost Variable", Jost, system-ui, sans-serif'
/** Width of the design. Every size of the design scales with `imageWidth / DESIGN_WIDTH`. */
export const DESIGN_WIDTH = 1280

const font = (weight: number, px: number, s: number) => `${weight} ${round(px * s)}px ${FONT_FAMILY}`
const round = (n: number) => Math.round(n * 100) / 100

/** Fonts that the drawing needs. The browser waits for them (`document.fonts.load`) before it draws. */
export function exportFonts(imageWidth: number): string[] {
  const s = imageWidth / DESIGN_WIDTH
  return [font(600, 30, s), font(600, 17, s), font(600, 15, s), font(400, 14, s), font(600, 13, s), font(400, 13, s)]
}

/** Width of a text in px with a font and a letter spacing. The browser gives `ctx.measureText`; tests give a fake. */
export type MeasureText = (text: string, font: string, letterSpacingPx: number) => number

export interface Rect { x: number, y: number, w: number, h: number }
export interface TextItem { text: string, x: number, y: number, font: string, color: string, align: 'left' | 'right' | 'center', maxWidth?: number }
export interface BoxItem {
  kind: Box['kind']
  /** Rectangle of the stroke centre line (the 3 px border of the design is inside the box). */
  stroke: Rect
  lineWidth: number
  dash: number[]
  color: string
  label: { rect: Rect, text: TextItem } | null
}

export interface ExportLayout {
  width: number
  height: number
  scale: number
  image: Rect
  boxes: BoxItem[]
  watermark: {
    clip: Rect
    centre: { x: number, y: number }
    /** Rotation in radians (−24° of the design). */
    angle: number
    font: string
    letterSpacing: number
    color: string
    alpha: number
    /** Lines in the rotated frame, relative to `centre`. */
    lines: { x: number, y: number, text: string }[]
  }
  footer: {
    band: Rect
    rule: Rect
    color: string
    ruleColor: string
    logo: { x: number, y: number, scale: number }
    texts: TextItem[]
  }
}

/**
 * Layout of the exported file, per the design `EvidenciaExportada` (1280 × 720 image plus an 80 px band). Every size
 * scales with the width of the image. The watermark keeps the line spacing (180 px), the offsets (−240 px and −60 px)
 * and the angle of the design, and repeats until it covers the whole image (the design covers only its centre).
 */
export function exportLayout(imageWidth: number, imageHeight: number, boxes: readonly Box[], texts: ExportTexts, measure: MeasureText): ExportLayout {
  if (!(imageWidth > 0 && imageHeight > 0)) throw new RangeError('image size')
  const s = imageWidth / DESIGN_WIDTH
  const W = imageWidth
  const H = imageHeight
  const footerH = round(80 * s)

  // ---- boxes and labels
  const lineWidth = round(3 * s)
  const labelH = round(30 * s)
  const labelPad = round(10 * s)
  const labelFont = font(600, 15, s)
  const boxItems: BoxItem[] = boxes.map((b) => {
    const [fx, fy, fw, fh] = b.bbox
    const r = { x: fx * W, y: fy * H, w: fw * W, h: fh * H }
    const color = b.kind === 'person' ? EXPORT_COLORS.person : EXPORT_COLORS.vehicle
    const stroke = { x: r.x + lineWidth / 2, y: r.y + lineWidth / 2, w: Math.max(0, r.w - lineWidth), h: Math.max(0, r.h - lineWidth) }
    let label: BoxItem['label'] = null
    if (b.label) {
      const w = Math.min(W, measure(b.label, labelFont, 0) + 2 * labelPad)
      // Same rules as the viewer: above the box, inside it when the box touches the top, right-aligned near the right edge.
      const y = r.y - labelH >= 0 ? r.y - labelH : r.y
      const x = Math.min(Math.max(0, fx > 0.75 ? r.x + r.w - w : r.x), W - w)
      label = { rect: { x, y, w, h: labelH }, text: { text: b.label, x: x + labelPad, y: y + labelH / 2, font: labelFont, color: EXPORT_COLORS.labelText, align: 'left', maxWidth: w - 2 * labelPad } }
    }
    return { kind: b.kind, stroke, lineWidth, dash: b.kind === 'vehicle' ? [round(10 * s), round(6 * s)] : [], color, label }
  })

  // ---- diagonal watermark
  const wmFont = font(600, 30, s)
  const spacing = round(3 * s)
  const unitW = Math.max(1, measure(texts.watermarkUnit, wmFont, spacing))
  const centre = { x: W / 2, y: H / 2 }
  const reach = Math.hypot(W, H) / 2
  const step = 180 * s
  const lines: ExportLayout['watermark']['lines'] = []
  // Design lines: y = 60 + 180 k, x = −240 (k even) or −60 (k odd), in the coordinates of the 1280 × 720 frame.
  const kMin = Math.floor((centre.y - reach - 60 * s) / step) - 1
  const kMax = Math.ceil((centre.y + reach - 60 * s) / step) + 1
  for (let k = kMin; k <= kMax; k++) {
    const y = 60 * s + k * step
    let x = (k % 2 === 0 ? -240 : -60) * s
    while (x > centre.x - reach) x -= unitW
    const repeats = Math.ceil((centre.x + reach - x) / unitW) + 1
    lines.push({ x: x - centre.x, y: y - centre.y, text: texts.watermarkUnit.repeat(repeats).trimEnd() })
  }

  // ---- footer band
  // Left: title and capture time. Right: 3 lines of 13 px, 19 px apart, centred in the band below the rule: id and
  // verification code, role and export time, preventive use. The right column takes at most half of the text width;
  // a longer line is narrowed by the canvas (`maxWidth`), so the left texts always keep the other half.
  const contentMid = H + 3 * s + (77 * s) / 2
  const right = W - 28 * s
  const leftX = (28 + 64 + 20) * s
  const gap = 20 * s
  const rightFont1 = font(600, 13, s)
  const rightFont2 = font(400, 13, s)
  const rightW = Math.max(measure(texts.exportLine, rightFont1, 0), measure(texts.exporterLine, rightFont2, 0), measure(texts.usage, rightFont2, 0))
  const rightMax = Math.min(rightW, (right - leftX - gap) / 2)
  const leftMax = Math.max(40 * s, right - rightMax - gap - leftX)
  const rightLine = (text: string, row: number, weight: string, color: string): TextItem =>
    ({ text, x: right, y: contentMid + (row - 1) * 19 * s, font: weight, color, align: 'right', maxWidth: rightMax })
  const footerTexts: TextItem[] = [
    { text: texts.title, x: leftX, y: H + 30.5 * s, font: font(600, 17, s), color: EXPORT_COLORS.text, align: 'left', maxWidth: leftMax },
    { text: texts.capture, x: leftX, y: H + 55 * s, font: font(400, 14, s), color: EXPORT_COLORS.muted, align: 'left', maxWidth: leftMax },
    rightLine(texts.exportLine, 0, rightFont1, EXPORT_COLORS.text),
    rightLine(texts.exporterLine, 1, rightFont2, EXPORT_COLORS.text),
    rightLine(texts.usage, 2, rightFont2, EXPORT_COLORS.muted),
  ]
  // The isotype fits 64 × 44 px (view box 158 × 110: the height limits it), centred like `preserveAspectRatio` meet.
  const logoScale = Math.min(64 / LOGO.width, 44 / LOGO.height) * s
  const logo = { x: 28 * s + (64 * s - LOGO.width * logoScale) / 2, y: contentMid - (LOGO.height * logoScale) / 2, scale: logoScale }

  return {
    width: W,
    height: round(H + footerH),
    scale: s,
    image: { x: 0, y: 0, w: W, h: H },
    boxes: boxItems,
    watermark: { clip: { x: 0, y: 0, w: W, h: H }, centre, angle: (-24 * Math.PI) / 180, font: wmFont, letterSpacing: spacing, color: EXPORT_COLORS.watermark, alpha: EXPORT_COLORS.watermarkAlpha, lines },
    footer: { band: { x: 0, y: H, w: W, h: footerH }, rule: { x: 0, y: H, w: W, h: round(3 * s) }, color: EXPORT_COLORS.band, ruleColor: EXPORT_COLORS.rule, logo, texts: footerTexts },
  }
}

// ---------------------------------------------------------------- states of the evidence (viewer and export)

export type EvidenceProblemKind = 'not_found' | 'gone' | 'unavailable' | 'rate_limited' | 'edge_offline' | 'timeout' | 'error'

export interface EvidenceProblem {
  kind: EvidenceProblemKind
  title: string
  detail: string
  /** False when a new try cannot help (the file does not exist or its retention expired). */
  retry: boolean
}

/** Short title of each 409 reason, by the stable `code` of the status response. An unknown code gets the generic title. */
const UNAVAILABLE_TITLES: Record<string, string> = {
  point_offline: 'Punto sin enlace',
  edge_failed: 'El borde no entregó la evidencia',
  rejected: 'Archivo descartado por integridad',
  no_space: 'Sin espacio para guardar',
}

/**
 * Problem shown for an answer of the evidence status endpoint (04_contrato_api.md §8.7). `reason` is the fixed Spanish
 * text of the server (it never carries internal details); it adds the cause of a 409 or a 429. `code` is its stable
 * code: it picks the title of a 409.
 */
export function evidenceProblem(status: number | null, reason?: string | null, code?: string | null): EvidenceProblem {
  switch (status) {
    case 404:
      return { kind: 'not_found', title: 'Evidencia no encontrada', detail: 'El punto no tiene la evidencia de este hallazgo.', retry: false }
    case 410:
      return { kind: 'gone', title: 'Evidencia retirada', detail: 'La retención de la evidencia venció en el punto. El archivo ya no existe.', retry: false }
    case 409:
      return { kind: 'unavailable', title: (code && UNAVAILABLE_TITLES[code]) || 'Evidencia no disponible', detail: reason || 'El punto no tiene enlace: la evidencia no está disponible ahora.', retry: true }
    case 429:
      return { kind: 'rate_limited', title: 'Límite de pedidos de evidencia', detail: reason || 'Pediste mucha evidencia en poco tiempo. Espera un momento.', retry: true }
    case 503:
      return { kind: 'edge_offline', title: 'Sin conexión con los puntos', detail: 'La plataforma no tiene conexión con el borde ahora. Intenta más tarde.', retry: true }
    case 202:
      return { kind: 'timeout', title: 'La evidencia no llegó a tiempo', detail: 'El punto todavía envía el archivo. Intenta de nuevo en unos segundos.', retry: true }
    default:
      return { kind: 'error', title: 'No se pudo cargar la evidencia', detail: 'El servidor no respondió. Intenta de nuevo.', retry: true }
  }
}
