import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EXPORT_ID, evidenceExportResponseSchema } from './tower'
import type { MeasureText } from './tower-evidence'
import { evidenceProblem, exporterRoleLabel, exportFileName, exportFonts, exportLayout, exportTexts, fmtExportDate, formatExportId, localYear, LOGO } from './tower-evidence'

/** Fake text width: 0.6 em per character plus the letter spacing. */
const measure: MeasureText = (text, font, spacing) => text.length * (Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) * 0.6 + spacing)

const FINDING = {
  code: 'H-02900',
  typeLabel: 'Sin casco',
  pointId: 'P-01',
  pointName: 'Frente Norte · Plataforma 1',
  zoneName: 'Acceso',
  capturedAt: '2026-11-13T18:49:12Z',
}
const TEXTS = exportTexts({ finding: FINDING, exportId: 'EXP-2026-000123', verificationCode: 'K7Q2-M9TX-4B', exporterRole: 'Analista', exportedAt: '2026-11-13T19:02:40Z' })

describe('export id and file name', () => {
  it('formats the id with a 6-digit sequence', () => {
    expect(formatExportId(2026, 123)).toBe('EXP-2026-000123')
    expect(formatExportId(2026, 1_234_567)).toBe('EXP-2026-1234567')
    expect(formatExportId(2026, 1)).toMatch(EXPORT_ID)
  })

  it.each([[2026, 0], [2026, -1], [2026, 1.5], [99, 1], [2026, 1e10]])('rejects year %s and sequence %s', (year, seq) => {
    expect(() => formatExportId(year, seq)).toThrow(RangeError)
  })

  it('uses the local year of the site (America/Santiago, UTC−3 in November)', () => {
    expect(localYear(Date.parse('2027-01-01T02:00:00Z'))).toBe(2026)
    expect(localYear(Date.parse('2027-01-01T04:00:00Z'))).toBe(2027)
  })

  it('names the file with the finding code and the export id', () => {
    expect(exportFileName('H-02900', 'EXP-2026-000123')).toBe('GC-HUB_H-02900_EXP-2026-000123.jpg')
  })

  it('gives the label of the highest role, never a name', () => {
    expect(exporterRoleLabel(['viewer', 'admin'])).toBe('Administrador')
    expect(exporterRoleLabel(['analyst'])).toBe('Analista')
    expect(exporterRoleLabel(['viewer'])).toBe('Lector')
    expect(exporterRoleLabel([])).toBe('Sin rol')
  })
})

describe('evidenceExportResponseSchema', () => {
  const ok = { exportId: 'EXP-2026-000123', verificationCode: 'K7Q2-M9TX-4B', findingId: '7c1f3b8e-4a8e-4d7b-9a51-1f3c0e2d9b10', findingCode: 'H-02900', exportedAt: '2026-11-13T19:02:40.000Z', exporterRole: 'Analista', fileName: 'GC-HUB_H-02900_EXP-2026-000123.jpg' }

  it('accepts a valid answer', () => {
    expect(evidenceExportResponseSchema.parse(ok)).toEqual(ok)
  })

  it.each([
    [{ ...ok, exportId: 'EXP-26-1' }, 'bad export id'],
    [{ ...ok, verificationCode: undefined }, 'no verification code'],
    [{ ...ok, verificationCode: 'K7Q2M9TX4B' }, 'code without groups'],
    [{ ...ok, verificationCode: 'K7Q2-M9TX-4I' }, 'code with a letter outside Crockford base32'],
    [{ ...ok, verificationCode: 'k7q2-m9tx-4b' }, 'code in lower case'],
    [{ ...ok, verificationCode: 'K7Q2-M9TX-4B5' }, 'code too long'],
    [{ ...ok, fileName: '../etc/passwd' }, 'path in the file name'],
    [{ ...ok, fileName: 'GC-HUB_H-02900_EXP-2026-000123.png' }, 'other extension'],
    [{ ...ok, exporterName: 'Andrés Analista' }, 'extra field with a name'],
    [{ ...ok, exportedAt: 'ayer' }, 'bad date'],
  ].map(([input, label]) => ({ input, label })))('rejects $label', ({ input }) => {
    expect(evidenceExportResponseSchema.safeParse(input).success).toBe(false)
  })
})

describe('texts of the exported file', () => {
  it('follows the design', () => {
    expect(TEXTS).toEqual({
      watermarkUnit: 'GC-HUB · USO PREVENTIVO · EXP-2026-000123 · K7Q2-M9TX-4B · ',
      title: 'H-02900 · Sin casco · P-01 Frente Norte, Plataforma 1 · Zona Acceso',
      capture: 'Captura: 13 nov 2026, 15:49:12 · Imagen anonimizada en el origen',
      exportLine: 'Exportación EXP-2026-000123 · verificación K7Q2-M9TX-4B',
      exporterLine: 'Rol Analista · 13 nov 2026, 16:02',
      usage: 'Uso preventivo. No disciplinario. · Motivo en la auditoría',
    })
  })

  it('does not repeat the zone prefix of the inventory names ("Z-Acceso")', () => {
    const texts = exportTexts({ finding: { ...FINDING, zoneName: 'Z-Acceso' }, exportId: 'EXP-2026-000123', verificationCode: 'K7Q2-M9TX-4B', exporterRole: 'Analista', exportedAt: '2026-11-13T19:02:40Z' })
    expect(texts.title.endsWith('· Zona Acceso')).toBe(true)
  })

  it('shows local time with a one-digit day', () => {
    expect(fmtExportDate('2026-12-05T03:04:05Z')).toBe('5 dic 2026, 00:04:05')
  })
})

describe('exportLayout', () => {
  const boxes = [
    { label: 'Persona sin casco', kind: 'person' as const, bbox: [520 / 1280, 250 / 720, 150 / 1280, 330 / 720] as [number, number, number, number] },
    { label: 'Equipo móvil', kind: 'vehicle' as const, bbox: [0.8, 0.02, 0.15, 0.2] as [number, number, number, number] },
  ]

  it('matches the design at 1280 × 720', () => {
    const l = exportLayout(1280, 720, boxes, TEXTS, measure)
    expect(l).toMatchObject({ width: 1280, height: 800, scale: 1, image: { x: 0, y: 0, w: 1280, h: 720 } })
    expect(l.footer.band).toEqual({ x: 0, y: 720, w: 1280, h: 80 })
    expect(l.footer.rule).toEqual({ x: 0, y: 720, w: 1280, h: 3 })
    // Isotype 64 × 44 px at 28 px from the left, centred in the band below the rule.
    expect(l.footer.logo.scale).toBeCloseTo(0.4)
    expect(l.footer.logo.y + (LOGO.height * l.footer.logo.scale) / 2).toBeCloseTo(761.5)
    expect(l.footer.texts.map(t => [t.text, t.x, t.align])).toEqual([
      [TEXTS.title, 112, 'left'],
      [TEXTS.capture, 112, 'left'],
      [TEXTS.exportLine, 1252, 'right'],
      [TEXTS.exporterLine, 1252, 'right'],
      [TEXTS.usage, 1252, 'right'],
    ])
    // The 3 right lines are 19 px apart, centred in the band below the rule.
    expect(l.footer.texts.slice(2).map(t => t.y)).toEqual([742.5, 761.5, 780.5])
    expect(l.watermark).toMatchObject({ angle: (-24 * Math.PI) / 180, letterSpacing: 3, alpha: 0.2, centre: { x: 640, y: 360 } })
    expect(l.watermark.font).toContain('600 30px')
  })

  it('draws the person box with the border inside and the label above it', () => {
    const [person] = exportLayout(1280, 720, boxes, TEXTS, measure).boxes
    expect(person).toMatchObject({ kind: 'person', lineWidth: 3, dash: [], color: '#F0766B' })
    expect(person!.stroke.x).toBeCloseTo(521.5)
    expect(person!.stroke.y).toBeCloseTo(251.5)
    expect(person!.stroke.w).toBeCloseTo(147)
    expect(person!.label!.rect).toMatchObject({ x: 520, y: 220, h: 30 })
  })

  it('puts the label of a box at the top inside the box, and right-aligns it near the right edge', () => {
    const [, vehicle] = exportLayout(1280, 720, boxes, TEXTS, measure).boxes
    const r = vehicle!.label!.rect
    expect(vehicle!.dash.length).toBe(2)
    expect(r.y).toBeCloseTo(0.02 * 720)
    expect(r.x + r.w).toBeCloseTo(0.95 * 1280)
  })

  it('keeps every label inside the image', () => {
    const edge = [{ label: 'x'.repeat(200), kind: 'person' as const, bbox: [0.9, 0.5, 0.1, 0.1] as [number, number, number, number] }]
    const r = exportLayout(1280, 720, edge, TEXTS, measure).boxes[0]!.label!.rect
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.x + r.w).toBeLessThanOrEqual(1280)
  })

  it('covers the whole image with the watermark at any size', () => {
    for (const [w, h] of [[1280, 720], [640, 360], [1920, 1080], [800, 800]] as const) {
      const l = exportLayout(w, h, [], TEXTS, measure)
      const reach = Math.hypot(w, h) / 2
      const ys = l.watermark.lines.map(line => line.y)
      expect(Math.min(...ys)).toBeLessThanOrEqual(-reach)
      expect(Math.max(...ys)).toBeGreaterThanOrEqual(reach)
      const unit = measure(TEXTS.watermarkUnit, l.watermark.font, l.watermark.letterSpacing)
      for (const line of l.watermark.lines) {
        expect(line.x).toBeLessThanOrEqual(-reach)
        expect(line.x + measure(line.text, l.watermark.font, l.watermark.letterSpacing)).toBeGreaterThanOrEqual(reach - unit * 0.05)
        expect(line.text).toContain('EXP-2026-000123')
      }
    }
  })

  it('keeps the design offsets of the watermark lines (−240 px and −60 px)', () => {
    const l = exportLayout(1280, 720, [], TEXTS, measure)
    const unit = measure(TEXTS.watermarkUnit, l.watermark.font, l.watermark.letterSpacing)
    const line60 = l.watermark.lines.find(line => line.y === 60 - 360)!
    const line240 = l.watermark.lines.find(line => line.y === 240 - 360)!
    expect((((line60.x + 640 + 240) % unit) + unit) % unit).toBeCloseTo(0)
    expect((((line240.x + 640 + 60) % unit) + unit) % unit).toBeCloseTo(0)
  })

  /** Width of the right column: the widest of its 3 lines with their own fonts. */
  const rightWidth = (l: ReturnType<typeof exportLayout>) => Math.max(...l.footer.texts.slice(2).map(t => measure(t.text, t.font, 0)))

  it('fits the right lines (id, code, role, time) without narrowing them at 1280 px, and scales down', () => {
    for (const [w, h] of [[1280, 720], [640, 360], [1920, 1080]] as const) {
      const l = exportLayout(w, h, [], TEXTS, measure)
      const [title, , ...rightLines] = l.footer.texts
      for (const line of rightLines) expect(measure(line.text, line.font, 0)).toBeLessThanOrEqual(line.maxWidth! + 1e-6)
      expect(title!.x + title!.maxWidth!).toBeLessThanOrEqual(rightLines[0]!.x - rightWidth(l))
      for (const line of rightLines) expect(line.y).toBeGreaterThan(h + 3 * l.scale)
      for (const line of rightLines) expect(line.y).toBeLessThan(h + 80 * l.scale)
    }
  })

  it('scales with the width of the image and limits the left texts so they never cover the right ones', () => {
    const l = exportLayout(640, 360, [], TEXTS, measure)
    expect(l).toMatchObject({ width: 640, height: 400, scale: 0.5 })
    expect(l.footer.band.h).toBe(40)
    const [title] = l.footer.texts
    expect(title!.font).toContain('8.5px')
    expect(l.footer.texts[2]!.font).toContain('6.5px')
    expect(title!.x + title!.maxWidth!).toBeLessThanOrEqual(l.footer.texts[2]!.x - rightWidth(l))
  })

  it('gives the right column at most half of the band, so a long line never hides the title', () => {
    const long = { ...TEXTS, exporterLine: `Rol ${'Administrador '.repeat(12)}· 13 nov 2026, 16:02` }
    const l = exportLayout(1280, 720, [], long, measure)
    const half = (1252 - 112 - 20) / 2
    for (const line of l.footer.texts.slice(2)) expect(line.maxWidth).toBeCloseTo(half)
    expect(l.footer.texts[0]!.maxWidth).toBeCloseTo(half)
  })

  it('rejects an empty image', () => {
    expect(() => exportLayout(0, 720, [], TEXTS, measure)).toThrow(RangeError)
  })

  it('lists the fonts to load before drawing', () => {
    expect(exportFonts(1280)).toContain('600 30px "Jost Variable", Jost, system-ui, sans-serif')
  })

  it('uses the same isotype as AppLogo.vue', () => {
    const logo = readFileSync(new URL('../../../app/components/AppLogo.vue', import.meta.url), 'utf8')
    for (const d of [...LOGO.arcs, LOGO.letters]) expect(logo).toContain(`d="${d}"`)
    expect(logo).toContain(`cx="${LOGO.disc.cx}" cy="${LOGO.disc.cy}" r="${LOGO.disc.r}"`)
  })
})

describe('evidenceProblem', () => {
  it.each([
    [404, 'not_found', false],
    [410, 'gone', false],
    [409, 'unavailable', true],
    [429, 'rate_limited', true],
    [503, 'edge_offline', true],
    [202, 'timeout', true],
    [500, 'error', true],
    [null, 'error', true],
  ] as const)('maps %s to %s', (status, kind, retry) => {
    expect(evidenceProblem(status)).toMatchObject({ kind, retry })
  })

  it('uses the reason of the server for a 409 and a 429', () => {
    expect(evidenceProblem(429, 'Llegaste al máximo diario.').detail).toBe('Llegaste al máximo diario.')
    expect(evidenceProblem(409, 'El punto no tiene enlace.').detail).toBe('El punto no tiene enlace.')
  })

  it.each([
    ['point_offline', 'Punto sin enlace'],
    ['edge_failed', 'El borde no entregó la evidencia'],
    ['rejected', 'Archivo descartado por integridad'],
    ['no_space', 'Sin espacio para guardar'],
    ['new_unknown_code', 'Evidencia no disponible'],
    [null, 'Evidencia no disponible'],
  ])('gives the 409 with code %s the title "%s" and keeps the detail of the server', (code, title) => {
    expect(evidenceProblem(409, 'Texto del servidor.', code)).toMatchObject({ kind: 'unavailable', title, detail: 'Texto del servidor.', retry: true })
  })
})
