// P8 · XLSX of a report (ADR 0022). Sheets "Resumen", "Hallazgos" and "Por punto" (plus "Caídas" in the availability
// report). Same model as the PDF and the preview (`reportContent`). No person data: no reviewer, no worker, no free text.
import { REVIEW_LABELS, SEVERITY_LABELS } from '../../shared/tower'
import { zoneOffset } from '../../shared/tower-compute'
import { DELIVERY_LABELS, REPORT_TYPE_LABELS } from '../../shared/tower-reports'
import type { ReportContent } from './tower-report-content'
import { pointList, REPORT_MAX_FINDINGS } from './tower-report-content'
import type { XlsxCell, XlsxSheet } from './tower-xlsx'
import { buildXlsx, excelSerial } from './tower-xlsx'

const NO_DATA = 'Sin datos'
/** Local time (America/Santiago) as an Excel date cell. */
const date = (iso: string | null): XlsxCell => (iso ? { value: excelSerial(Date.parse(iso) + zoneOffset(Date.parse(iso))), format: 'datetime' } : null)
const pctCell = (n: number | null): XlsxCell => (n === null ? NO_DATA : { value: n, format: 'decimal' })
const int = (n: number): XlsxCell => ({ value: n, format: 'int' })

export function reportXlsx(c: ReportContent): Uint8Array {
  const r = c.report
  const t = c.totals
  const summary: XlsxCell[][] = [
    ['Reporte', r.id],
    ['Nombre', r.label],
    ['Tipo', REPORT_TYPE_LABELS[r.type]],
    ['Período desde (hora local)', date(r.periodFrom)],
    ['Período hasta (hora local)', date(r.periodTo)],
    ['Generado (hora local)', date(r.generatedAt)],
    ['Entrega', r.onDemand ? 'Generado a pedido' : DELIVERY_LABELS[r.delivery]],
    ['Alcance', `${c.activatedPointIds.length} puntos: ${pointList(c.activatedPointIds)}`],
    ['Datos simulados', c.simulated ? 'Sí. El reporte sale del mundo simulado de desarrollo.' : 'No'],
    ['Hallazgos críticos', int(t.critical)],
    ['Hallazgos no críticos', int(t.nonCritical)],
    ['Hallazgos en total', int(t.total)],
    ['Confirmados', int(t.confirmed)],
    ['Descartados', int(t.dismissed)],
    ['Escalados', int(t.escalated)],
    ['Pendientes', int(t.pending)],
    ['Turno día', int(t.dayShift)],
    ['Turno noche', int(t.nightShift)],
    ['Cumplimiento EPP (%)', pctCell(c.compliance.all)],
    ['Cumplimiento EPP turno día (%)', pctCell(c.compliance.day)],
    ['Cumplimiento EPP turno noche (%)', pctCell(c.compliance.night)],
    ['Observaciones EPP', int(c.compliance.observations)],
    ['Disponibilidad de la flota (%)', pctCell(c.availability)],
    ['Uso', 'Imágenes anonimizadas en el origen. Uso preventivo. No disciplinario. La IA sugiere. Una persona decide.'],
    ...(c.development ? [['Ambiente', 'Desarrollo. No es evidencia de aceptación del servicio.']] : []),
  ]

  const findings: XlsxCell[][] = c.findings.map(f => [
    date(f.capturedAt),
    f.code,
    f.pointId,
    f.zoneName,
    f.typeLabel,
    SEVERITY_LABELS[f.severity],
    f.shift === 'day' ? 'Día' : 'Noche',
    REVIEW_LABELS[f.review],
  ])
  if (c.findingsTotal > c.findings.length) {
    findings.push([`La hoja muestra ${c.findings.length} de ${c.findingsTotal} hallazgos (límite ${REPORT_MAX_FINDINGS}).`])
  }

  const byPoint: XlsxCell[][] = c.byPoint.map(p => [
    p.pointId,
    p.name ?? '',
    int(p.critical),
    int(p.nonCritical),
    int(p.confirmed),
    int(p.dismissed),
    int(p.escalated),
    int(p.pending),
    c.activatedPointIds.includes(p.pointId) ? pctCell(p.availability) : 'No activado',
    p.cameras === null ? NO_DATA : int(p.cameras),
    int(p.outages),
    int(p.maintenance),
    int(p.incidents),
  ])
  byPoint.push(['Total', '', int(t.critical), int(t.nonCritical), int(t.confirmed), int(t.dismissed), int(t.escalated), int(t.pending), pctCell(c.availability)])

  const sheets: XlsxSheet[] = [
    { name: 'Resumen', columns: [{ header: 'Campo', width: 34 }, { header: 'Valor', width: 60 }], rows: summary },
    {
      name: 'Hallazgos',
      columns: [
        { header: 'Hora local', width: 18, format: 'datetime' },
        { header: 'Código', width: 16 },
        { header: 'Punto', width: 8 },
        { header: 'Zona', width: 28 },
        { header: 'Tipo', width: 40 },
        { header: 'Severidad', width: 12 },
        { header: 'Turno', width: 8 },
        { header: 'Decisión', width: 16 },
      ],
      rows: findings,
    },
    {
      name: 'Por punto',
      columns: [
        { header: 'Punto', width: 8 },
        { header: 'Nombre', width: 30 },
        { header: 'Críticos', width: 10 },
        { header: 'No críticos', width: 11 },
        { header: 'Confirmados', width: 12 },
        { header: 'Descartados', width: 12 },
        { header: 'Escalados', width: 10 },
        { header: 'Pendientes', width: 11 },
        { header: 'Disponibilidad (%)', width: 17 },
        { header: 'Cámaras', width: 9 },
        { header: 'Caídas', width: 8 },
        { header: 'Mantenciones', width: 13 },
        { header: 'Incidentes abiertos', width: 18 },
      ],
      rows: byPoint,
    },
  ]
  if (r.type === 'availability') {
    const outages: XlsxCell[][] = c.outages.map(o => [o.pointId, date(o.start), o.end ? date(o.end) : 'En curso', int(o.minutes), o.causeLabel])
    if (c.outagesTotal > c.outages.length) outages.push([`La hoja muestra ${c.outages.length} de ${c.outagesTotal} caídas y mantenciones.`])
    sheets.push({
      name: 'Caídas',
      columns: [{ header: 'Punto', width: 8 }, { header: 'Inicio (hora local)', width: 18 }, { header: 'Fin (hora local)', width: 18 }, { header: 'Minutos en el período', width: 20 }, { header: 'Causa', width: 20 }],
      rows: outages,
    })
  }
  return buildXlsx(sheets, { title: `${r.label} · ${r.id}` })
}
