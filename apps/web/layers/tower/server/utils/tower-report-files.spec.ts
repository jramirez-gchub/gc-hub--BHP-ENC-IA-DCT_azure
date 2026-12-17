// P8 files on the frozen seed (ADR 0022): the own PDF writer and template, the own XLSX writer and the CSV helper.
// The tests read the files back (PDF content streams, XLSX ZIP parts) and compare them with the content model.
import { crc32, inflateRawSync, inflateSync } from 'node:zlib'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TowerStore } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { seedYesterday } from '../tests/seed-data'
import { CSV_BOM, toCsv } from './tower-csv'
import { PdfDocument, PdfLimitError, textWidth, toWinAnsi, wrapRuns } from './tower-pdf'
import type { ReportContent } from './tower-report-content'
import { REPORT_RECENT_CRITICAL, reportContent } from './tower-report-content'
import { reportPdf } from './tower-report-pdf'
import { reportXlsx } from './tower-report-xlsx'
import { allReports, onDemandPeriod, reportDetail, requestReport } from './tower-reports'
import { buildXlsx, columnName, xmlText } from './tower-xlsx'

let ds: TowerStore
beforeEach(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})

const daily = () => allReports(ds).find(r => r.id === `RPT-D-${seedYesterday()}`)!

// ---------------------------------------------------------------- readers for the tests
/** Text of each page: the literal strings of the `Tj` operators of its content stream, in order. */
function pdfPages(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes)
  const pages: string[] = []
  let at = 0
  for (;;) {
    const start = raw.indexOf('stream\n', at, 'latin1')
    if (start < 0) break
    const end = raw.indexOf('\nendstream', start, 'latin1')
    const data = inflateSync(raw.subarray(start + 7, end)).toString('latin1')
    const strings = [...data.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1]!.replace(/\\(.)/g, '$1'))
    pages.push(strings.join(' '))
    at = end + 10
  }
  return pages
}

function unzip(bytes: Uint8Array): Map<string, string> {
  const buf = Buffer.from(bytes)
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4B, 0x05, 0x06]))
  expect(eocd).toBeGreaterThan(0)
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, string>()
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014B50)
    const crc = buf.readUInt32LE(p + 16)
    const size = buf.readUInt32LE(p + 20)
    const nameLength = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const offset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLength).toString('utf8')
    const localName = buf.readUInt16LE(offset + 26)
    const localExtra = buf.readUInt16LE(offset + 28)
    const data = inflateRawSync(buf.subarray(offset + 30 + localName + localExtra, offset + 30 + localName + localExtra + size))
    expect(crc32(data)).toBe(crc)
    out.set(name, data.toString('utf8'))
    p += 46 + nameLength + extra + comment
  }
  return out
}

/** Shared strings in order, unescaped. */
const sharedStrings = (xml: string) => [...xml.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map(m => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'))

// ---------------------------------------------------------------- PDF writer
describe('PDF writer', () => {
  it('encodes the Spanish characters in WinAnsi and replaces what it cannot encode', () => {
    expect(toWinAnsi('áéíóúñüÁÉÍÓÚÑÜ¿¡º%')).toEqual([0xE1, 0xE9, 0xED, 0xF3, 0xFA, 0xF1, 0xFC, 0xC1, 0xC9, 0xCD, 0xD3, 0xDA, 0xD1, 0xDC, 0xBF, 0xA1, 0xBA, 0x25])
    expect(toWinAnsi('·–—€')).toEqual([0xB7, 150, 151, 128])
    expect(toWinAnsi('ŝ😀')).toEqual([0x73, 0x3F])
    expect(toWinAnsi('a\nb\u0007')).toEqual([0x61, 0x20, 0x62])
  })

  it('wraps text at spaces, splits a long word and keeps a no-break space', () => {
    const style = { size: 10 }
    const lines = wrapRuns([{ text: 'Persona a menos de 12 m de equipo móvil en la zona de exclusión', style }], 120)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(120.001)
    const long = wrapRuns([{ text: 'x'.repeat(200), style }], 50)
    expect(long.length).toBeGreaterThan(5)
    for (const line of long) expect(line.width).toBeLessThanOrEqual(50.001)
    const kept = wrapRuns([{ text: 'Cumplimiento 93,1 %', style }], textWidth('Cumplimiento 93,1', style) + 2)
    expect(kept.map(l => l.runs.map(r => r.text).join(''))).toEqual(['Cumplimiento', '93,1 %'])
  })

  it('writes a valid file: header, object offsets, cross-reference table and trailer', () => {
    const doc = new PdfDocument({ maxPages: 3 })
    doc.addPage().text(10, 20, 'Línea (con paréntesis) y barra \\', { size: 10 })
    doc.addPage()
    const bytes = doc.toBytes({ title: 'Prueba ñ' })
    const text = Buffer.from(bytes).toString('latin1')
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n /gm)].map(m => Number(m[1]))
    expect(offsets).toHaveLength(5 + 2 * 2)
    offsets.forEach((offset, i) => expect(text.slice(offset, offset + `${i + 1} 0 obj\n`.length)).toBe(`${i + 1} 0 obj\n`))
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(startxref, startxref + 4)).toBe('xref')
    expect(text).toContain('/Count 2')
    expect(pdfPages(bytes)[0]).toBe('Línea (con paréntesis) y barra \\')
  })

  it('stops at the page limit', () => {
    const doc = new PdfDocument({ maxPages: 2 })
    doc.addPage()
    doc.addPage()
    expect(() => doc.addPage()).toThrow(PdfLimitError)
  })
})

// ---------------------------------------------------------------- report PDF
describe('report PDF', () => {
  it('says that a report of a development server is not evidence, also without simulated data (ADR 0038)', () => {
    const content = { ...reportContent(ds, daily()), simulated: false }
    expect(content.development).toBe(true)
    const development = pdfPages(reportPdf(content)).join(' ')
    expect(development).toContain('Ambiente de desarrollo.')
    expect(development).not.toContain('Datos simulados.')
    expect(pdfPages(reportPdf({ ...content, development: false })).join(' ')).not.toContain('Ambiente de desarrollo.')
  })

  it('has the brand layout: title, simulated notice, numbered sections of the preview and a footer on every page', () => {
    const report = daily()
    const content = reportContent(ds, report)
    const pages = pdfPages(reportPdf(content))
    const all = pages.join(' ')
    expect(pages.length).toBeGreaterThanOrEqual(2)
    expect(all).toContain('Reporte diario de seguridad')
    expect(all).toContain(report.id)
    expect(all).toContain('Datos simulados.')
    pages.forEach((page, i) => {
      expect(page).toContain(`Página ${i + 1} de ${pages.length}`)
      expect(page).toContain('Imágenes anonimizadas en el origen')
      expect(page).toContain('Torre de Control HSS')
    })
    // Same sections, names and order as the preview of the API.
    const sections = reportDetail(ds, report).sections
    let from = 0
    sections.forEach((s, i) => {
      // The heading is two runs: the number in blue and " · title".
      const at = all.indexOf(`${i + 1}  · ${s.title}`, from)
      expect(at, s.title).toBeGreaterThanOrEqual(from)
      from = at
    })
    expect(all).toContain('Cómo leer este reporte'.toUpperCase())
  })

  it('prints the numbers of the content model', () => {
    const content = reportContent(ds, daily())
    const all = pdfPages(reportPdf(content)).join(' ')
    const n = (v: number) => new Intl.NumberFormat('es-CL').format(v)
    expect(all).toContain(n(content.totals.critical))
    expect(all).toContain(`Total del día: ${n(content.totals.total)}`)
    expect(all).toContain(`Turno día (08:00 a 20:00): ${n(content.totals.dayShift)}`)
    expect(all).toContain(`La tabla muestra ${Math.min(REPORT_RECENT_CRITICAL, content.totals.critical)} de ${n(content.totals.critical)}`)
    for (const p of content.byPoint) expect(all).toContain(p.pointId)
    // The bars of the hours add up to the findings of the day.
    expect(content.series.mode).toBe('hour')
    expect(content.series.bars.reduce((s, b) => s + b.day + b.night, 0)).toBe(content.totals.total)
  })

  it('has no person data: no reviewer name, no free text of a person', () => {
    const content = reportContent(ds, daily())
    const all = pdfPages(reportPdf(content)).join(' ')
    const names = new Set(ds.findings.flatMap(f => (f.review.decidedBy ? [f.review.decidedBy.name] : [])))
    expect(names.size).toBeGreaterThan(0)
    for (const name of names) expect(all).not.toContain(name)
    for (const name of names) expect(JSON.stringify(content)).not.toContain(name)
  })

  it('never leaves the box "Cómo leer este reporte" alone on a page', () => {
    for (const report of allReports(ds)) {
      const content = reportContent(ds, report)
      if (!content) continue
      const pages = pdfPages(reportPdf(content))
      pages.forEach((page, i) => {
        if (!page.includes('CÓMO LEER ESTE REPORTE')) return
        // Besides the box, the page has more body content (a section heading) or it is the only page.
        expect(pages.length === 1 || /\d · /.test(page), `${report.id} page ${i + 1}`).toBe(true)
        expect(page).toContain(`Página ${i + 1} de ${pages.length}`)
      })
    }
  })

  it('flows long content to more pages and repeats the table header', () => {
    const content = reportContent(ds, daily())
    const base = pdfPages(reportPdf(content)).length
    const many: ReportContent = {
      ...content,
      byPoint: Array.from({ length: 90 }, (_, i) => ({ ...content.byPoint[0]!, pointId: `P-${String(i + 1).padStart(2, '0')}`, name: `Punto de prueba con un nombre largo número ${i + 1} para forzar el ajuste de línea` })),
    }
    const pages = pdfPages(reportPdf(many))
    expect(pages.length).toBeGreaterThan(base + 2)
    // "Confirmados" is a header of the table by point: it comes again on each page of the table.
    expect(pages.filter(p => p.includes('Confirmados')).length).toBeGreaterThan(2)
  })

  it('applies the template to every report type', async () => {
    for (const type of ['weekly', 'monthly'] as const) {
      const report = allReports(ds).find(r => r.type === type && r.generatedAt)!
      const content = reportContent(ds, report)
      expect(content.series.mode).toBe('day')
      expect(content.series.bars.reduce((s, b) => s + b.day + b.night, 0)).toBe(content.totals.total)
      expect(pdfPages(reportPdf(content)).join(' ')).toContain('Hallazgos por día')
    }
    const hss = (await requestReport('hss_events', 'Eventos HSS · generado a pedido', onDemandPeriod('hss_events', ds.now)))!
    const hssText = pdfPages(reportPdf(reportContent(ds, hss))).join(' ')
    expect(hssText).toContain('Reporte de eventos HSS')
    expect(hssText).toContain('ESCALADOS')
    expect(hssText).not.toContain('Tendencia de cumplimiento EPP')
    const availability = (await requestReport('availability', 'Disponibilidad · generado a pedido', onDemandPeriod('availability', ds.now)))!
    const content = reportContent(ds, availability)
    expect(content.sections.map(s => s.id)).toEqual(['availability', 'outages', 'incidents'])
    const text = pdfPages(reportPdf(content)).join(' ')
    expect(text).toContain('Disponibilidad por punto')
    expect(text).toContain('Caídas del período')
    expect(text).not.toContain('Hallazgos por hora')
  })
})

// ---------------------------------------------------------------- XLSX
describe('XLSX writer', () => {
  it('names columns and escapes XML text', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
    expect(xmlText('a & b < c > "d" \u0001 _x000D_')).toBe('a &amp; b &lt; c &gt; &quot;d&quot;  _x005F_x000D_')
  })

  it('writes text that looks like a formula as text, never as a formula', () => {
    const parts = unzip(buildXlsx([{ name: 'Hoja', columns: [{ header: 'Valor', width: 10 }], rows: [['=1+1'], ['+56 9'], ['-3'], ['@SUM(A1)'], ['<b>&</b>'], [7]] }], { title: 'Prueba' }))
    const sheet = parts.get('xl/worksheets/sheet1.xml')!
    expect(sheet).not.toContain('<f>')
    for (const row of [2, 3, 4, 5]) expect(sheet).toContain(`<c r="A${row}" t="s" s="5">`)
    expect(sheet).toContain('<c r="A6" t="s">')
    expect(sheet).toContain('<c r="A7"><v>7</v></c>')
    expect(parts.get('xl/styles.xml')).toContain('quotePrefix="1"')
    expect(sharedStrings(parts.get('xl/sharedStrings.xml')!)).toEqual(['Valor', '=1+1', '+56 9', '-3', '@SUM(A1)', '<b>&</b>'])
  })
})

describe('report XLSX', () => {
  it('has the parts of a workbook, the sheets, a bold frozen header and typed cells', () => {
    const content = reportContent(ds, daily())
    const parts = unzip(reportXlsx(content))
    for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml']) {
      expect(parts.has(name), name).toBe(true)
    }
    expect(parts.get('[Content_Types].xml')).toContain('spreadsheetml.sheet.main+xml')
    expect([...parts.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1])).toEqual(['Resumen', 'Hallazgos', 'Por punto'])
    const findings = parts.get('xl/worksheets/sheet2.xml')!
    expect(findings).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>')
    expect(findings).toContain('<col min="1" max="1" width="18" customWidth="1"/>')
    expect(findings).toMatch(/<c r="A1" t="s" s="1">/)
    // One row per finding of the day, after the header. The hour is a date cell.
    expect((findings.match(/<row /g) ?? []).length).toBe(content.totals.total + 1)
    expect(findings).toMatch(/<c r="A2" s="4"><v>\d+\.\d+<\/v><\/c>/)
    const strings = sharedStrings(parts.get('xl/sharedStrings.xml')!)
    expect(strings).toContain('Sin casco')
    expect(strings).toContain('Críticos')
    // The summary has the critical count as a number cell.
    const summary = parts.get('xl/worksheets/sheet1.xml')!
    expect(summary).toContain(`<c r="B11" s="2"><v>${content.totals.critical}</v></c>`)
    expect(strings[Number(/<c r="A11" t="s"><v>(\d+)<\/v>/.exec(summary)![1])]).toBe('Hallazgos críticos')
    // A development server says it in the workbook too (ADR 0038).
    expect(strings).toContain('Desarrollo. No es evidencia de aceptación del servicio.')
    // No person data.
    const names = new Set(ds.findings.flatMap(f => (f.review.decidedBy ? [f.review.decidedBy.name] : [])))
    for (const name of names) expect(strings).not.toContain(name)
  })

  it('caps the rows and says so in a note row', () => {
    const content = reportContent(ds, daily())
    const capped: ReportContent = { ...content, findings: content.findings.slice(0, 3), findingsTotal: content.findings.length }
    const parts = unzip(reportXlsx(capped))
    expect((parts.get('xl/worksheets/sheet2.xml')!.match(/<row /g) ?? []).length).toBe(1 + 3 + 1)
    expect(sharedStrings(parts.get('xl/sharedStrings.xml')!).some(s => s.startsWith(`La hoja muestra 3 de ${content.findings.length} hallazgos`))).toBe(true)
  })
})

// ---------------------------------------------------------------- CSV
describe('CSV', () => {
  it('starts with the UTF-8 byte order mark, uses CRLF, quotes every cell and blocks formulas', () => {
    const csv = toCsv([['punto', 'zona'], ['P-01', 'Excavación "norte"'], ['=HYPERLINK("x")', '-1'], [null, 3]])
    expect(csv.startsWith(CSV_BOM)).toBe(true)
    expect(Buffer.from(csv, 'utf8').subarray(0, 3)).toEqual(Buffer.from([0xEF, 0xBB, 0xBF]))
    expect(csv.slice(1)).toBe('"punto","zona"\r\n"P-01","Excavación ""norte"""\r\n"\'=HYPERLINK(""x"")","\'-1"\r\n"","3"\r\n')
  })
})
