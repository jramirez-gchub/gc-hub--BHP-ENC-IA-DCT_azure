// P8 · PDF template of the reports (ADR 0022). It draws the GC-HUB brand design (docs/adr/0022) with the own PDF
// writer of `tower-pdf.ts`: header with the isotype, meta row, KPI tiles, numbered sections, footer on every page.
// The content flows: a block that does not fit goes to a new page, a table repeats its header after a break.
// Every number comes from `reportContent()`, the same model as the preview.
import { REVIEW_LABELS } from '../../shared/tower'
import { DELIVERY_LABELS } from '../../shared/tower-reports'
import type { ReportType } from '../../shared/tower-reports'
import { localParts } from '../../shared/tower-compute'
import type { PdfPage, PdfPathCommand, PdfRun, PdfTextStyle } from './tower-pdf'
import { PDF_A4, PdfDocument, textWidth, wrapRuns } from './tower-pdf'
import type { ReportContent, ReportSectionId } from './tower-report-content'
import { COMPLIANCE_DEFINITION, criticalNote, fmtNumber, fmtPercent, notActivatedText, pendingText, pointList, REPORT_RECENT_CRITICAL } from './tower-report-content'

/** Upper bound of the work of one PDF. The content caps keep a report far below it. */
export const REPORT_PDF_MAX_PAGES = 40

const C = {
  text: '#1B2532',
  muted: '#566475',
  primary: '#1F5CA8',
  chart: '#2671CB',
  slate: '#687888',
  fill: '#EEF2F6',
  rule: '#D9E0E9',
  ruleStrong: '#8492A4',
  ok: '#1A7F4B',
  white: '#FFFFFF',
} as const

// The design is 794 x 1123 px (A4 at 96 dpi): 1 px = 0.75 pt.
const MARGIN = { top: 30, side: 36, bottom: 27 }
const WIDTH = PDF_A4.width - 2 * MARGIN.side
const GAP = 13.5
const LH = 1.4

const S = {
  body: { size: 9.75, color: C.text } as PdfTextStyle,
  bodyBold: { size: 9.75, color: C.text, font: 'bold' } as PdfTextStyle,
  small: { size: 9, color: C.muted } as PdfTextStyle,
  smallBold: { size: 9, color: C.text, font: 'bold' } as PdfTextStyle,
  th: { size: 8.5, color: C.muted, font: 'bold' } as PdfTextStyle,
  label: { size: 9, color: C.muted, font: 'bold', charSpacing: 0.72 } as PdfTextStyle,
  /** KPI tile label: Helvetica is wider than Jost, so a smaller size keeps "HALLAZGOS CRÍTICOS" on one line. */
  tileLabel: { size: 8.25, color: C.muted, font: 'bold', charSpacing: 0.4 } as PdfTextStyle,
  eyebrow: { size: 9, color: C.muted, font: 'bold', charSpacing: 1.26 } as PdfTextStyle,
  h1: { size: 19.5, color: C.text, font: 'bold' } as PdfTextStyle,
  h2: { size: 11.25, color: C.text, font: 'bold' } as PdfTextStyle,
  kpi: { size: 22.5, color: C.text, font: 'bold' } as PdfTextStyle,
}

const FOOTER_TEXT = 'Imágenes anonimizadas en el origen · Uso preventivo. No disciplinario. · La IA sugiere. Una persona decide.'

const TITLES: Record<ReportType, string> = {
  daily: 'Reporte diario de seguridad',
  weekly: 'Reporte semanal de seguridad',
  monthly: 'Reporte mensual de seguridad',
  hss_events: 'Reporte de eventos HSS',
  availability: 'Reporte de disponibilidad de puntos y cámaras',
  timelapse: 'Reporte time-lapse',
}
const KINDS: Record<ReportType, string> = {
  daily: 'Reporte diario',
  weekly: 'Reporte semanal',
  monthly: 'Reporte mensual',
  hss_events: 'Eventos HSS',
  availability: 'Disponibilidad',
  timelapse: 'Time-lapse',
}
const PERIOD_NOUN: Record<ReportType, string> = { daily: 'día', weekly: 'semana', monthly: 'mes', hss_events: 'período', availability: 'período', timelapse: 'período' }

// ---------------------------------------------------------------- dates in America/Santiago, in Spanish
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const two = (n: number) => String(n).padStart(2, '0')
const hm = (ms: number) => {
  const p = localParts(ms)
  return `${two(p.hour)}:${two(p.minute)}`
}
const dayMonth = (ms: number) => {
  const p = localParts(ms)
  return `${p.day} ${MONTHS_SHORT[p.month - 1]}`
}
const longDate = (ms: number, weekday: boolean) => {
  const p = localParts(ms)
  const wd = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]
  return `${weekday ? `${wd} ` : ''}${p.day} de ${MONTHS[p.month - 1]} de ${p.year}`
}
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const dateTime = (iso: string) => {
  const ms = Date.parse(iso)
  return `${dayMonth(ms)} ${localParts(ms).year}, ${hm(ms)}`
}

function dateLine(c: ReportContent): string {
  const { report, period } = c
  if (!period) return 'Sin período'
  if (report.onDemand) return `Del ${longDate(period.from, false)}, ${hm(period.from)} al ${longDate(period.to, false)}, ${hm(period.to)} · generado a pedido`
  if (report.type === 'daily') return capitalize(longDate(period.from, true))
  if (report.type === 'monthly') {
    const p = localParts(period.from)
    return `${capitalize(MONTHS[p.month - 1]!)} de ${p.year}`
  }
  return `Del ${longDate(period.from, true)} al ${longDate(period.to - 1, true)}`
}

// ---------------------------------------------------------------- layout
const lh = (style: PdfTextStyle) => style.size * LH
/** Baseline of a text line whose box starts at `top`. */
const baseline = (top: number, style: PdfTextStyle) => top + lh(style) / 2 + 0.35 * style.size
const runs = (text: string, style: PdfTextStyle): PdfRun[] => [{ text, style }]

/** Draws wrapped runs; returns the height. With `measure` it only measures. */
function paragraph(page: PdfPage | null, x: number, y: number, width: number, content: PdfRun[], align: 'left' | 'right' | 'center' = 'left'): number {
  const lines = wrapRuns(content, width)
  const lineHeight = Math.max(...content.map(r => lh(r.style)), 0)
  if (page) {
    lines.forEach((line, i) => {
      const dx = align === 'right' ? width - line.width : align === 'center' ? (width - line.width) / 2 : 0
      page.textLine(x + dx, baseline(y + i * lineHeight, content[0]!.style), line)
    })
  }
  return lines.length * lineHeight
}
const measure = (width: number, content: PdfRun[]) => paragraph(null, 0, 0, width, content)

// The isotype of AppLogo.vue (viewBox 0 0 158 110). An SVG arc of 90 degrees is a cubic Bézier with k = 0.5523.
function halfRing(cx: number, cy: number, r: number): PdfPathCommand[] {
  const k = 0.5523 * r
  return [['M', cx, cy - r], ['C', cx - k, cy - r, cx - r, cy - k, cx - r, cy], ['C', cx - r, cy + k, cx - k, cy + r, cx, cy + r]]
}
function circle(cx: number, cy: number, r: number): PdfPathCommand[] {
  const k = 0.5523 * r
  return [
    ['M', cx + r, cy], ['C', cx + r, cy + k, cx + k, cy + r, cx, cy + r], ['C', cx - k, cy + r, cx - r, cy + k, cx - r, cy],
    ['C', cx - r, cy - k, cx - k, cy - r, cx, cy - r], ['C', cx + k, cy - r, cx + r, cy - k, cx + r, cy], ['Z'],
  ]
}
const LOGO_WORD: PdfPathCommand[] = [
  ['M', 102, 48], ['L', 102, 62], ['M', 110, 48], ['L', 110, 62], ['M', 102, 55], ['L', 110, 55],
  ['M', 116, 48], ['L', 116, 60.4], ['L', 124, 60.4], ['L', 124, 48],
  ['M', 130, 49.6], ['L', 137.5, 49.6], ['L', 137.5, 60.4], ['L', 130, 60.4], ['Z'], ['M', 130, 55], ['L', 137.5, 55],
]
function logo(page: PdfPage, x: number, y: number, width: number): number {
  const at = { x, y, scale: width / 158 }
  page.path([...halfRing(56, 55, 47), ['M', 51.5, 27], ['L', 51.5, 106.5], ...halfRing(118, 55, 47)], at, { stroke: C.slate, lineWidth: 9 })
  page.path(circle(120, 55, 33), at, { fill: C.chart })
  page.path(LOGO_WORD, at, { stroke: C.white, lineWidth: 3.2, lineJoin: 1 })
  return 110 * at.scale
}

/** The cursor of the content flow. A block that does not fit goes to a new page. */
class Flow {
  page!: PdfPage
  y = 0
  private top = 0
  constructor(private readonly doc: PdfDocument, private readonly header: (page: PdfPage, first: boolean) => number, readonly bottom: number) {
    this.newPage()
  }

  newPage(): void {
    const first = this.doc.pages.length === 0
    this.page = this.doc.addPage()
    this.y = this.header(this.page, first)
    this.top = this.y
  }

  /** Space for `height` points: a new page if the block does not fit (and the page has content). */
  ensure(height: number): void {
    if (this.y + height > this.bottom && this.y > this.top + 0.5) this.newPage()
  }

  gap(height = GAP): void {
    if (this.y > this.top + 0.5) this.y += height
  }
}

interface Column { title: string, width: number, align?: 'left' | 'right' }
interface Row { cells: PdfRun[][], total?: boolean, colors?: (string | undefined)[], bold?: boolean[] }
const PAD_Y = 4.5
const PAD_X = 6

function cellBox(cols: readonly Column[], i: number) {
  const x = MARGIN.side + cols.slice(0, i).reduce((s, c) => s + c.width * WIDTH, 0)
  const w = cols[i]!.width * WIDTH
  const left = i === 0 ? 0 : PAD_X
  const right = i === cols.length - 1 ? 0 : PAD_X
  return { x: x + left, w: w - left - right }
}

function rowHeight(cols: readonly Column[], row: Row): number {
  return 2 * PAD_Y + Math.max(...row.cells.map((cell, i) => measure(cellBox(cols, i).w, cell)))
}

function headerHeight(cols: readonly Column[]): number {
  return 2 * PAD_Y + Math.max(...cols.map((col, i) => measure(cellBox(cols, i).w, runs(col.title, S.th))))
}

function drawTableHeader(flow: Flow, cols: readonly Column[]): void {
  const h = headerHeight(cols)
  cols.forEach((col, i) => {
    const box = cellBox(cols, i)
    paragraph(flow.page, box.x, flow.y + PAD_Y, box.w, runs(col.title, S.th), col.align === 'right' ? 'right' : 'left')
  })
  flow.page.line(MARGIN.side, flow.y + h, MARGIN.side + WIDTH, flow.y + h, C.text, 1.125)
  flow.y += h
}

/** Height of the header and the first row: a section heading stays on the same page as them. */
function tableKeep(cols: readonly Column[], rows: readonly Row[]): number {
  return headerHeight(cols) + (rows[0] ? rowHeight(cols, rows[0]) : 0)
}
/** A table that flows: the header comes again on each new page. The heading before it keeps `tableKeep()` points. */
function table(flow: Flow, cols: readonly Column[], rows: readonly Row[]): void {
  flow.ensure(tableKeep(cols, rows))
  drawTableHeader(flow, cols)
  rows.forEach((row, r) => {
    const h = rowHeight(cols, row)
    if (flow.y + h > flow.bottom) {
      flow.newPage()
      drawTableHeader(flow, cols)
    }
    if (row.total) flow.page.line(MARGIN.side, flow.y, MARGIN.side + WIDTH, flow.y, C.text, 1.125)
    row.cells.forEach((cell, i) => {
      const box = cellBox(cols, i)
      const styled = cell.map(run => ({ text: run.text, style: { ...run.style, ...(row.colors?.[i] ? { color: row.colors[i] } : {}), ...(row.total || row.bold?.[i] ? { font: 'bold' as const } : {}) } }))
      paragraph(flow.page, box.x, flow.y + PAD_Y, box.w, styled, cols[i]!.align === 'right' ? 'right' : 'left')
    })
    const nextIsTotal = rows[r + 1]?.total
    if (!row.total && !nextIsTotal) flow.page.line(MARGIN.side, flow.y + h, MARGIN.side + WIDTH, flow.y + h, C.rule, 0.75)
    flow.y += h
  })
}

const H2_HEIGHT = lh(S.h2) + 6

/** Numbered section heading, kept on the same page as the first `keep` points of its content. */
function heading(flow: Flow, n: number, title: string, keep: number): void {
  flow.gap()
  flow.ensure(H2_HEIGHT + keep)
  paragraph(flow.page, MARGIN.side, flow.y, WIDTH, [{ text: String(n), style: { ...S.h2, color: C.primary } }, { text: ` · ${title}`, style: S.h2 }])
  flow.y += H2_HEIGHT
}

function note(flow: Flow, text: string, style: PdfTextStyle = S.small): void {
  const h = measure(WIDTH, runs(text, style))
  flow.ensure(h)
  paragraph(flow.page, MARGIN.side, flow.y, WIDTH, runs(text, style))
  flow.y += h
}

interface HBar { label: PdfRun[], value: number | null, fraction: number, color: string, valueText: string }
function hbarsHeight(items: readonly HBar[], labelW: number, track: number): number[] {
  return items.map(item => Math.max(measure(labelW, item.label), track, lh(S.bodyBold)))
}
function hbars(flow: Flow, items: readonly HBar[], opts: { labelW: number, valueW: number, track: number }): void {
  const heights = hbarsHeight(items, opts.labelW, opts.track)
  items.forEach((item, i) => {
    const h = heights[i]!
    if (i > 0) flow.y += 6
    flow.ensure(h)
    const y = flow.y
    paragraph(flow.page, MARGIN.side, y + (h - measure(opts.labelW, item.label)) / 2, opts.labelW, item.label)
    const trackX = MARGIN.side + opts.labelW + 9
    const trackW = WIDTH - opts.labelW - opts.valueW - 18
    const trackY = y + (h - opts.track) / 2
    flow.page.rect(trackX, trackY, trackW, opts.track, { fill: C.fill, radius: 1.5 })
    if (item.value !== null && item.fraction > 0) flow.page.rect(trackX, trackY, Math.max(1.5, trackW * Math.min(1, item.fraction)), opts.track, { fill: item.color, radius: 1.5 })
    paragraph(flow.page, MARGIN.side + WIDTH - opts.valueW, y + (h - lh(S.bodyBold)) / 2, opts.valueW, runs(item.valueText, S.bodyBold), 'right')
    flow.y += h
  })
}

const CHART_H = 84
/** Height of the bar chart with its labels and the legend (2 lines at most). */
const chartHeight = () => CHART_H + 3 + lh(S.small) + 6 + 2 * lh(S.small)
function drawBarChart(flow: Flow, c: ReportContent): void {
  const bars = c.series.bars
  const page = flow.page
  const w = WIDTH - 6
  const n = Math.max(bars.length, 1)
  const gap = Math.min(4.5, (w / n) * 0.25)
  // A few bars (a week that just started) keep the width of a daily bar, centered.
  const barW = Math.min(36, (w - gap * (n - 1)) / n)
  const x0 = MARGIN.side + 3 + (w - (barW * n + gap * (n - 1))) / 2
  const max = Math.max(1, ...bars.map(b => b.day + b.night))
  const valueSize = Math.max(5.5, Math.min(9, ...bars.map(b => 9 * barW / Math.max(1, textWidth(fmtNumber(b.day + b.night), { size: 9 }) + 1))))
  const valueStyle = { size: valueSize, color: C.muted }
  const top = flow.y
  const baseY = top + CHART_H
  const maxH = CHART_H - lh(valueStyle) - 2
  bars.forEach((b, i) => {
    const x = x0 + i * (barW + gap)
    const total = b.day + b.night
    const hDay = (b.day / max) * maxH
    const hNight = (b.night / max) * maxH
    page.rect(x, baseY - hDay, barW, hDay, { fill: C.primary })
    page.rect(x, baseY - hDay - hNight, barW, hNight, { fill: C.slate })
    const text = fmtNumber(total)
    page.text(x + (barW - textWidth(text, valueStyle)) / 2, baseY - hDay - hNight - 3, text, valueStyle)
  })
  page.line(MARGIN.side, baseY, MARGIN.side + WIDTH, baseY, C.ruleStrong, 0.75)
  // Labels: every bar if they fit, else every k-th bar.
  const widest = Math.max(1, ...bars.map(b => textWidth(b.label, S.small)))
  const step = Math.max(1, Math.ceil((widest + 3) / (barW + gap)))
  bars.forEach((b, i) => {
    if (i % step) return
    const x = x0 + i * (barW + gap)
    page.text(x + (barW - textWidth(b.label, S.small)) / 2, baseline(baseY + 3, S.small), b.label, S.small)
  })
  let y = baseY + 3 + lh(S.small) + 6
  let x = MARGIN.side
  const legend = [
    { color: C.primary, text: `Turno día (08:00 a 20:00): ${fmtNumber(c.totals.dayShift)} ${c.totals.dayShift === 1 ? 'hallazgo' : 'hallazgos'}` },
    { color: C.slate, text: `Turno noche: ${fmtNumber(c.totals.nightShift)} ${c.totals.nightShift === 1 ? 'hallazgo' : 'hallazgos'}` },
  ]
  for (const item of legend) {
    const itemW = 7.5 + 4.5 + textWidth(item.text, S.small)
    if (x > MARGIN.side && x + itemW > MARGIN.side + WIDTH) {
      x = MARGIN.side
      y += lh(S.small)
    }
    page.rect(x, y + (lh(S.small) - 7.5) / 2, 7.5, 7.5, { fill: item.color, radius: 1.5 })
    page.text(x + 12, baseline(y, S.small), item.text, S.small)
    x += itemW + 13.5
  }
  flow.y = y + lh(S.small)
}

const pointCell = (c: ReportContent, id: string): PdfRun[] => {
  const name = c.byPoint.find(p => p.pointId === id)?.name
  return [{ text: id, style: S.bodyBold }, ...(name ? [{ text: ` · ${name}`, style: S.body }] : [])]
}
const cell = (text: string, style: PdfTextStyle = S.body): PdfRun[] => runs(text, style)

function findingTime(c: ReportContent, iso: string): string {
  const ms = Date.parse(iso)
  return c.series.mode === 'hour' ? hm(ms) : `${dayMonth(ms)} ${hm(ms)}`
}

// ---------------------------------------------------------------- sections
function section(flow: Flow, c: ReportContent, id: ReportSectionId, n: number, title: string): void {
  switch (id) {
    case 'by_time': {
      heading(flow, n, title, chartHeight())
      drawBarChart(flow, c)
      return
    }
    case 'by_point': {
      const cols: Column[] = [{ title: 'Punto', width: 0.25 }, ...['Críticos', 'No críticos', 'Confirmados', 'Descartados', 'Escalados', 'Pendientes'].map(t => ({ title: t, width: 0.125, align: 'right' as const }))]
      const values = (p: { critical: number, nonCritical: number, confirmed: number, dismissed: number, escalated: number, pending: number }) =>
        [p.critical, p.nonCritical, p.confirmed, p.dismissed, p.escalated, p.pending].map(v => cell(fmtNumber(v)))
      const rows: Row[] = [
        ...c.byPoint.map(p => ({ cells: [pointCell(c, p.pointId), ...values(p)] })),
        { cells: [cell('Total'), ...values(c.totals)], total: true },
      ]
      heading(flow, n, title, tableKeep(cols, rows))
      table(flow, cols, rows)
      return
    }
    case 'by_type': {
      const max = Math.max(1, ...c.byType.map(t => t.count))
      const items: HBar[] = c.byType.map(t => ({ label: cell(t.label), value: t.count, fraction: t.count / max, color: C.chart, valueText: fmtNumber(t.count) }))
      if (!items.length) {
        heading(flow, n, title, lh(S.body))
        note(flow, 'Sin hallazgos en el período.', S.body)
        return
      }
      const opts = { labelW: 201, valueW: 36, track: 7.5 }
      heading(flow, n, title, hbarsHeight(items, opts.labelW, opts.track)[0]!)
      hbars(flow, items, opts)
      return
    }
    case 'critical': {
      const rows: Row[] = c.findings.filter(f => f.severity === 'critical').slice(0, REPORT_RECENT_CRITICAL).map(f => ({
        cells: [cell(findingTime(c, f.capturedAt)), cell(f.pointId), cell(f.zoneName), cell(f.typeLabel), cell(REVIEW_LABELS[f.review])],
        colors: [undefined, undefined, undefined, undefined, f.review === 'confirmed' ? C.ok : C.muted],
        bold: [false, true, false, false, true],
      }))
      if (!rows.length) {
        heading(flow, n, title, lh(S.body))
        note(flow, 'Sin hallazgos críticos en el período.', S.body)
        return
      }
      const cols: Column[] = [
        { title: 'Hora', width: c.series.mode === 'hour' ? 0.1 : 0.16 },
        { title: 'Punto', width: 0.1 },
        { title: 'Zona', width: c.series.mode === 'hour' ? 0.26 : 0.23 },
        { title: 'Tipo de hallazgo', width: c.series.mode === 'hour' ? 0.34 : 0.31 },
        { title: 'Decisión', width: 0.2 },
      ]
      heading(flow, n, title, tableKeep(cols, rows))
      table(flow, cols, rows)
      flow.y += 6
      note(flow, criticalNote(c))
      return
    }
    case 'compliance': {
      const items: HBar[] = [
        { label: cell('Turno día'), value: c.compliance.day, fraction: (c.compliance.day ?? 0) / 100, color: C.primary, valueText: fmtPercent(c.compliance.day) },
        { label: cell('Turno noche'), value: c.compliance.night, fraction: (c.compliance.night ?? 0) / 100, color: C.slate, valueText: fmtPercent(c.compliance.night) },
        { label: cell(`Total del ${PERIOD_NOUN[c.report.type]}`, S.bodyBold), value: c.compliance.all, fraction: (c.compliance.all ?? 0) / 100, color: C.chart, valueText: fmtPercent(c.compliance.all) },
      ]
      const opts = { labelW: 112.5, valueW: 48, track: 9 }
      heading(flow, n, title, hbarsHeight(items, opts.labelW, opts.track).reduce((a, b) => a + b + 6, 0))
      hbars(flow, items, opts)
      flow.y += 7.5
      note(flow, c.compliance.all === null ? 'Sin datos: no hay observaciones de EPP en el período.' : `${COMPLIANCE_DEFINITION} Observaciones del período: ${fmtNumber(c.compliance.observations)}.`)
      return
    }
    case 'points':
    case 'availability': {
      const withMaintenance = id === 'availability'
      const cols: Column[] = [
        { title: 'Punto', width: withMaintenance ? 0.35 : 0.4 },
        { title: 'Disponibilidad', width: withMaintenance ? 0.15 : 0.18, align: 'right' },
        { title: 'Cámaras', width: withMaintenance ? 0.11 : 0.12, align: 'right' },
        { title: 'Caídas', width: withMaintenance ? 0.11 : 0.12, align: 'right' },
        ...(withMaintenance ? [{ title: 'Mantenciones', width: 0.14, align: 'right' as const }] : []),
        { title: 'Incidentes abiertos', width: withMaintenance ? 0.14 : 0.18, align: 'right' },
      ]
      const activated = c.byPoint.filter(p => c.activatedPointIds.includes(p.pointId))
      const rows: Row[] = activated.map(p => ({
        cells: [
          pointCell(c, p.pointId),
          cell(fmtPercent(p.availability)),
          cell(p.cameras === null ? 'Sin datos' : fmtNumber(p.cameras)),
          cell(fmtNumber(p.outages)),
          ...(withMaintenance ? [cell(fmtNumber(p.maintenance))] : []),
          cell(fmtNumber(p.incidents)),
        ],
      }))
      if (withMaintenance && rows.length) {
        const sum = (k: 'outages' | 'maintenance' | 'incidents') => fmtNumber(activated.reduce((s, p) => s + p[k], 0))
        const cameras = activated.every(p => p.cameras === null) ? 'Sin datos' : fmtNumber(activated.reduce((s, p) => s + (p.cameras ?? 0), 0))
        rows.push({ cells: [cell('Flota'), cell(fmtPercent(c.availability)), cell(cameras), cell(sum('outages')), cell(sum('maintenance')), cell(sum('incidents'))], total: true })
      }
      heading(flow, n, title, rows.length ? tableKeep(cols, rows) : lh(S.body))
      if (rows.length) table(flow, cols, rows)
      else note(flow, 'Sin puntos activados en el período.', S.body)
      flow.y += 6
      note(flow, `${notActivatedText(c)} Disponibilidad (KPI-11): tiempo con servicio dividido por el tiempo comprometido. Una mantención no cuenta como caída.`)
      return
    }
    case 'outages': {
      const rows: Row[] = c.outages.map(o => ({
        cells: [cell(o.pointId), cell(dateTime(o.start)), cell(o.end ? dateTime(o.end) : 'En curso'), cell(`${fmtNumber(o.minutes)} min`), cell(o.causeLabel)],
        bold: [true],
      }))
      const cols: Column[] = [{ title: 'Punto', width: 0.12 }, { title: 'Inicio', width: 0.22 }, { title: 'Fin', width: 0.22 }, { title: 'Duración en el período', width: 0.16, align: 'right' }, { title: 'Causa', width: 0.28 }]
      heading(flow, n, title, rows.length ? tableKeep(cols, rows) : lh(S.body))
      if (!rows.length) {
        note(flow, 'Sin caídas ni mantenciones en el período.', S.body)
        return
      }
      table(flow, cols, rows)
      if (c.outagesTotal > c.outages.length) {
        flow.y += 6
        note(flow, `La tabla muestra ${fmtNumber(c.outages.length)} de ${fmtNumber(c.outagesTotal)} caídas y mantenciones.`)
      }
      return
    }
    case 'incidents': {
      const rows: Row[] = c.incidents.map(i => ({ cells: [cell(i.pointId), cell(i.componentLabel), cell(dateTime(i.openedAt)), cell(i.statusLabel)], bold: [true] }))
      const cols: Column[] = [{ title: 'Punto', width: 0.14 }, { title: 'Componente', width: 0.3 }, { title: 'Abierto', width: 0.3 }, { title: 'Estado', width: 0.26 }]
      heading(flow, n, title, rows.length ? tableKeep(cols, rows) : lh(S.body))
      if (!rows.length) {
        note(flow, 'Sin incidentes abiertos en el período.', S.body)
        return
      }
      table(flow, cols, rows)
      if (c.incidentsTotal > c.incidents.length) {
        flow.y += 6
        note(flow, `La tabla muestra ${fmtNumber(c.incidents.length)} de ${fmtNumber(c.incidentsTotal)} incidentes.`)
      }
      return
    }
    case 'pending': {
      const text = pendingText(c)
      heading(flow, n, title, measure(WIDTH, cell(text)))
      note(flow, text, S.body)
    }
  }
}

// ---------------------------------------------------------------- page parts
function firstHeader(page: PdfPage, c: ReportContent): number {
  const y = MARGIN.top
  const logoW = 39
  const logoH = logo(page, MARGIN.side, y, logoW)
  const textX = MARGIN.side + logoW + 7.5
  const leftH = lh({ size: 11.25 }) + lh(S.eyebrow)
  const top = y + (logoH - leftH) / 2
  page.text(textX, baseline(top, { size: 11.25 }), 'Torre de Control HSS', { size: 11.25, font: 'bold', color: C.text })
  page.text(textX, baseline(top + lh({ size: 11.25 }), S.eyebrow), 'GC-HUB · TORRE DE CONTROL HSS', S.eyebrow)
  const kind = KINDS[c.report.type].toUpperCase()
  const kindStyle = { ...S.eyebrow, color: C.primary }
  const right = MARGIN.side + WIDTH
  page.text(right - textWidth(kind, kindStyle) + kindStyle.charSpacing!, baseline(top, kindStyle), kind, kindStyle)
  const idStyle = { size: 9.75, color: C.muted }
  page.text(right - textWidth(c.report.id, idStyle), baseline(top + lh(S.eyebrow), idStyle), c.report.id, idStyle)
  const ruleY = y + logoH + 9
  page.rect(MARGIN.side, ruleY, WIDTH, 2.25, { fill: C.primary })
  return ruleY + 2.25 + GAP
}

function nextHeader(page: PdfPage, c: ReportContent): number {
  const y = MARGIN.top
  const logoW = 30
  const logoH = logo(page, MARGIN.side, y, logoW)
  const titleStyle = { size: 9.75, font: 'bold' as const, color: C.text }
  page.text(MARGIN.side + logoW + 7.5, baseline(y + (logoH - lh(titleStyle)) / 2, titleStyle), 'Torre de Control HSS', titleStyle)
  const parts = [KINDS[c.report.type], ...(c.period ? [`${dayMonth(c.period.from)} ${localParts(c.period.from).year}`] : []), c.report.id].join(' · ')
  page.text(MARGIN.side + WIDTH - textWidth(parts, S.small), baseline(y + (logoH - lh(S.small)) / 2, S.small), parts, S.small)
  const ruleY = y + logoH + 7.5
  page.rect(MARGIN.side, ruleY, WIDTH, 2.25, { fill: C.primary })
  return ruleY + 2.25 + 15
}

function footerLayout(total: number) {
  const pageLabel = `Página ${total} de ${total}`
  const labelW = textWidth(pageLabel, S.small) + 4
  const textW = WIDTH - labelW - 12
  const lines = wrapRuns(runs(FOOTER_TEXT, S.small), textW)
  return { textW, lines, height: 7.5 + lines.length * lh(S.small) }
}

function footer(page: PdfPage, index: number, total: number, layout: ReturnType<typeof footerLayout>): void {
  const top = page.height - MARGIN.bottom - layout.height
  page.line(MARGIN.side, top, MARGIN.side + WIDTH, top, C.ruleStrong, 0.75)
  layout.lines.forEach((line, i) => page.textLine(MARGIN.side, baseline(top + 7.5 + i * lh(S.small), S.small), line))
  const label = `Página ${index + 1} de ${total}`
  const y = top + 7.5 + ((layout.lines.length - 1) * lh(S.small)) / 2
  page.text(MARGIN.side + WIDTH - textWidth(label, S.small), baseline(y, S.small), label, S.small)
}

interface Tile { label: string, value: string, note: string }
function tiles(c: ReportContent): Tile[] {
  const t = c.totals
  const noun = PERIOD_NOUN[c.report.type]
  if (c.report.type === 'availability') {
    const sum = (k: 'outages' | 'maintenance' | 'incidents') => c.byPoint.reduce((s, p) => s + p[k], 0)
    return [
      { label: 'Disponibilidad', value: fmtPercent(c.availability), note: `Puntos activados: ${fmtNumber(c.activatedPointIds.length)}` },
      { label: 'Caídas', value: fmtNumber(sum('outages')), note: 'Sin contar mantenciones' },
      { label: 'Mantenciones', value: fmtNumber(sum('maintenance')), note: 'No cuentan como caída' },
      { label: 'Incidentes', value: fmtNumber(sum('incidents')), note: 'Abiertos en el período' },
    ]
  }
  const share = t.total ? `${fmtNumber(Math.round((t.critical / t.total) * 100))} % del total del ${noun}` : `Sin hallazgos en el ${noun}`
  const third = c.report.type === 'hss_events'
    ? { label: 'Escalados', value: fmtNumber(t.escalated), note: 'Escalados a HSS' }
    : { label: 'Cumplimiento EPP', value: fmtPercent(c.compliance.all), note: `Día ${fmtPercent(c.compliance.day)} · noche ${fmtPercent(c.compliance.night)}` }
  return [
    { label: 'Hallazgos críticos', value: fmtNumber(t.critical), note: share },
    { label: 'No críticos', value: fmtNumber(t.nonCritical), note: `Total del ${noun}: ${fmtNumber(t.total)}` },
    third,
    { label: 'Pendientes', value: fmtNumber(t.pending), note: 'Hallazgos sin decisión' },
  ]
}

function metaRow(flow: Flow, c: ReportContent): void {
  const r = c.report
  const n = c.activatedPointIds.length
  const deliveryOk = r.delivery === 'on_time'
  const due = r.dueAt ? Date.parse(r.dueAt) : null
  const items: { label: string, value: string, color?: string, bold?: boolean }[] = [
    { label: 'Período', value: c.period ? `${dayMonth(c.period.from)} ${hm(c.period.from)} a ${dayMonth(c.period.to)} ${hm(c.period.to)}` : 'Sin período' },
    { label: 'Generado', value: r.generatedAt ? dateTime(r.generatedAt) : 'Pendiente' },
    { label: 'Alcance', value: `${fmtNumber(n)} ${n === 1 ? 'punto' : 'puntos'}: ${pointList(c.activatedPointIds)}` },
    {
      label: 'Entrega',
      value: r.onDemand ? 'Generado a pedido' : `${DELIVERY_LABELS[r.delivery]}${due ? ` (plazo ${r.type === 'daily' ? hm(due) : `${dayMonth(due)} ${hm(due)}`})` : ''}`,
      color: deliveryOk || r.onDemand ? C.ok : C.text,
      bold: true,
    },
  ]
  const pad = { x: 10.5, y: 9 }
  const colW = (WIDTH - 2 * pad.x - 3 * 9) / 4
  const valueStyle = (item: typeof items[number]): PdfTextStyle => ({ ...S.body, ...(item.color ? { color: item.color } : {}), ...(item.bold ? { font: 'bold' as const } : {}) })
  const heights = items.map(item => measure(colW, cell(item.label.toUpperCase(), S.label)) + measure(colW, cell(item.value, valueStyle(item))))
  const h = 2 * pad.y + Math.max(...heights)
  flow.ensure(h)
  flow.page.rect(MARGIN.side, flow.y, WIDTH, h, { fill: C.fill, radius: 4.5 })
  items.forEach((item, i) => {
    const x = MARGIN.side + pad.x + i * (colW + 9)
    const lh1 = paragraph(flow.page, x, flow.y + pad.y, colW, cell(item.label.toUpperCase(), S.label))
    paragraph(flow.page, x, flow.y + pad.y + lh1, colW, cell(item.value, valueStyle(item)))
  })
  flow.y += h
}

function tileRow(flow: Flow, c: ReportContent): void {
  const items = tiles(c)
  const pad = { x: 10.5, y: 9 }
  const w = (WIDTH - 3 * 9) / 4
  const inner = w - 2 * pad.x
  const labelH = Math.max(...items.map(t => measure(inner, cell(t.label.toUpperCase(), S.tileLabel))))
  const noteH = Math.max(...items.map(t => measure(inner, cell(t.note, S.small))))
  const h = 2 * pad.y + labelH + 3 + S.kpi.size + 3 + noteH
  flow.ensure(h)
  items.forEach((t, i) => {
    const x = MARGIN.side + i * (w + 9)
    flow.page.rect(x, flow.y, w, h, { stroke: C.rule, lineWidth: 0.75, radius: 4.5 })
    paragraph(flow.page, x + pad.x, flow.y + pad.y, inner, cell(t.label.toUpperCase(), S.tileLabel))
    const valueTop = flow.y + pad.y + labelH + 3
    flow.page.text(x + pad.x, valueTop + S.kpi.size * 0.86, t.value, S.kpi)
    paragraph(flow.page, x + pad.x, valueTop + S.kpi.size + 3, inner, cell(t.note, S.small))
  })
  flow.y += h
}

function howToRead(flow: Flow, c: ReportContent): void {
  const lines = c.report.type === 'availability'
    ? [
        'La disponibilidad sale de las caídas que informa cada punto. Una ventana de mantención aprobada no cuenta como tiempo comprometido.',
        'El reporte no identifica personas. No muestra nombres de quienes revisan ni de trabajadores.',
        'Cada descarga de este archivo queda en el registro de auditoría de la Torre de Control.',
      ]
    : [
        'Un hallazgo es un evento que la IA detecta. Una persona confirma, descarta o escala cada hallazgo.',
        'El reporte no identifica personas. Las imágenes se anonimizan en el punto antes de salir de la faena.',
        'Cada descarga de este archivo queda en el registro de auditoría de la Torre de Control.',
      ]
  const pad = { x: 10.5, y: 9 }
  const inner = WIDTH - 2 * pad.x
  const title = cell('CÓMO LEER ESTE REPORTE', S.label)
  const h = 2 * pad.y + measure(inner, title) + lines.reduce((s, l) => s + 4.5 + measure(inner, cell(l)), 0)
  flow.gap()
  flow.ensure(h)
  flow.page.rect(MARGIN.side, flow.y, WIDTH, h, { fill: C.fill, radius: 4.5 })
  let y = flow.y + pad.y
  y += paragraph(flow.page, MARGIN.side + pad.x, y, inner, title)
  for (const line of lines) y += 4.5 + paragraph(flow.page, MARGIN.side + pad.x, y + 4.5, inner, cell(line))
  flow.y += h
}

/**
 * The PDF of a report. Spanish only (the report language `en` is pending: see 04_contrato_api.md §7.4).
 * The box "Cómo leer este reporte" never falls alone on the last page: when it would open a new page, the document is
 * built again with the box before the last section, so that section shares the page with it.
 */
export function reportPdf(c: ReportContent): Uint8Array {
  const first = buildReportPdf(c, false)
  return first.loneBox && c.sections.length ? buildReportPdf(c, true).bytes : first.bytes
}

function buildReportPdf(c: ReportContent, boxBeforeLast: boolean): { bytes: Uint8Array, loneBox: boolean } {
  const doc = new PdfDocument({ maxPages: REPORT_PDF_MAX_PAGES })
  // The footer reserve uses the widest page label that the limit allows.
  const layout = footerLayout(REPORT_PDF_MAX_PAGES)
  const bottom = PDF_A4.height - MARGIN.bottom - layout.height - 10
  const flow = new Flow(doc, (page, first) => (first ? firstHeader(page, c) : nextHeader(page, c)), bottom)

  const titleH = measure(WIDTH, cell(TITLES[c.report.type], S.h1))
  paragraph(flow.page, MARGIN.side, flow.y, WIDTH, cell(TITLES[c.report.type], S.h1))
  flow.y += titleH + 1.5
  flow.y += paragraph(flow.page, MARGIN.side, flow.y, WIDTH, cell(dateLine(c), { size: 11.25, color: C.muted }))
  flow.gap()
  metaRow(flow, c)
  if (c.simulated || c.development) {
    const content: PdfRun[] = c.simulated
      ? [{ text: 'Datos simulados.', style: S.smallBold }, { text: ' Este reporte sale del mundo simulado de desarrollo. No es evidencia de aceptación del servicio.', style: S.small }]
      : [{ text: 'Ambiente de desarrollo.', style: S.smallBold }, { text: ' Este reporte sale de un punto de prueba. No es evidencia de aceptación del servicio.', style: S.small }]
    const h = 12 + measure(WIDTH - 21, content)
    flow.gap()
    flow.ensure(h)
    flow.page.rect(MARGIN.side, flow.y, WIDTH, h, { stroke: C.ruleStrong, lineWidth: 0.75, dash: [3, 2], radius: 4.5 })
    paragraph(flow.page, MARGIN.side + 10.5, flow.y + 6, WIDTH - 21, content)
    flow.y += h
  }
  if (c.period) {
    flow.gap()
    tileRow(flow, c)
  }
  if (!c.sections.length) {
    flow.gap()
    note(flow, 'Sin datos: el reporte no tiene período ni secciones.', S.body)
  }
  const last = c.sections.length - 1
  let loneBox = false
  c.sections.forEach((s, i) => {
    if (boxBeforeLast && i === last) howToRead(flow, c)
    section(flow, c, s.id, i + 1, s.title)
  })
  if (!boxBeforeLast) {
    const pagesBefore = doc.pages.length
    howToRead(flow, c)
    loneBox = doc.pages.length > pagesBefore
  }

  doc.pages.forEach((page, i) => footer(page, i, doc.pages.length, layout))
  const bytes = doc.toBytes({ title: `${TITLES[c.report.type]} · ${c.report.id}`, producer: 'GC-HUB · Torre de Control HSS', createdAt: c.report.generatedAt ? new Date(c.report.generatedAt) : undefined })
  return { bytes, loneBox }
}
