// Own PDF 1.4 writer (ADR 0022). No dependency: vector shapes, text with the standard fonts Helvetica and
// Helvetica-Bold in WinAnsiEncoding, text measuring and line wrapping. The report template is in
// `tower-report-pdf.ts`. Coordinates of this API are points (1/72 in) from the TOP-LEFT corner of the page.
import { deflateSync } from 'node:zlib'

/** A4 in points. */
export const PDF_A4 = { width: 595.28, height: 841.89 } as const

export type PdfFontName = 'regular' | 'bold'
export interface PdfTextStyle {
  font?: PdfFontName
  /** Font size in points. */
  size: number
  /** Hex color "#RRGGBB". Default: black. */
  color?: string
  /** Extra space after each character, in points (letter spacing). */
  charSpacing?: number
}
export interface PdfRun { text: string, style: PdfTextStyle }
/** A wrapped line: runs with their x offset from the start of the line. */
export interface PdfLine { runs: { text: string, style: PdfTextStyle, x: number }[], width: number }

export type PdfPathCommand = ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number] | ['Z']

export class PdfLimitError extends Error {}

// Advance widths (1/1000 em) of the WinAnsi codes 32 to 255. Source: Adobe Core 14 AFM metrics, Helvetica and
// Helvetica-Bold, Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated. All Rights Reserved.
// Codes without a glyph in WinAnsi (127, 129, 141, 143, 144, 157) have width 0 and are never written.
const WIDTHS: Record<PdfFontName, readonly number[]> = {
  regular: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
    556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 0,
    556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 222, 222, 333, 333, 350, 556, 1000,
    333, 1000, 500, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
    400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722,
    667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
    556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584,
    611, 556, 556, 556, 556, 500, 556, 500,
  ],
  bold: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
    611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 0,
    556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 278, 278, 500, 500, 350, 556, 1000,
    333, 1000, 556, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333,
    400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722,
    667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
    556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584,
    611, 611, 611, 611, 611, 556, 611, 556,
  ],
}
const FONT_RESOURCE: Record<PdfFontName, string> = { regular: 'F1', bold: 'F2' }

/** Unicode characters of the WinAnsi range 128 to 159. */
const WIN_ANSI_HIGH: Record<number, number> = {
  0x20AC: 128, 0x201A: 130, 0x0192: 131, 0x201E: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x02C6: 136, 0x2030: 137,
  0x0160: 138, 0x2039: 139, 0x0152: 140, 0x017D: 142, 0x2018: 145, 0x2019: 146, 0x201C: 147, 0x201D: 148, 0x2022: 149,
  0x2013: 150, 0x2014: 151, 0x02DC: 152, 0x2122: 153, 0x0161: 154, 0x203A: 155, 0x0153: 156, 0x017E: 158, 0x0178: 159,
}
/** Common characters outside WinAnsi and their nearest WinAnsi text. */
const SUBSTITUTES: Record<number, string> = {
  0x2010: '-', 0x2011: '-', 0x2012: '-', 0x2212: '-', 0x2009: ' ', 0x200A: ' ', 0x202F: ' ', 0x2007: ' ', 0x2264: '<=', 0x2265: '>=', 0x2192: '->',
}

function winAnsiByte(cp: number): number | null {
  if ((cp >= 32 && cp <= 126) || (cp >= 160 && cp <= 255)) return cp
  return WIN_ANSI_HIGH[cp] ?? null
}

/**
 * Text as WinAnsi bytes. Tab and line breaks become a space; other control characters are dropped. A character
 * outside WinAnsi becomes its base letter without the accent, a substitute, or "?".
 */
export function toWinAnsi(text: string): number[] {
  const out: number[] = []
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 63
    if (cp === 9 || cp === 10 || cp === 13) {
      out.push(32)
      continue
    }
    if (cp < 32 || cp === 127) continue
    const byte = winAnsiByte(cp)
    if (byte !== null) {
      out.push(byte)
      continue
    }
    const fallback = SUBSTITUTES[cp] ?? char.normalize('NFD').replace(/\p{M}/gu, '')
    const bytes = [...fallback].map(c => winAnsiByte(c.codePointAt(0) ?? 63))
    if (fallback && bytes.every(b => b !== null)) out.push(...(bytes as number[]))
    else out.push(63)
  }
  return out
}

/** Width of a text in points. */
export function textWidth(text: string, style: PdfTextStyle): number {
  const widths = WIDTHS[style.font ?? 'regular']
  const bytes = toWinAnsi(text)
  const units = bytes.reduce((sum, b) => sum + (widths[b - 32] ?? 0), 0)
  return (units / 1000) * style.size + (style.charSpacing ?? 0) * bytes.length
}

interface Token { text: string, style: PdfTextStyle, space: boolean, width: number }

/** Splits a word that is wider than the line into pieces that fit. */
function splitWord(token: Token, maxWidth: number): Token[] {
  const pieces: Token[] = []
  let current = ''
  for (const char of token.text) {
    if (current && textWidth(current + char, token.style) > maxWidth) {
      pieces.push({ ...token, text: current, width: textWidth(current, token.style) })
      current = ''
    }
    current += char
  }
  if (current) pieces.push({ ...token, text: current, width: textWidth(current, token.style) })
  return pieces
}

/** Wraps styled runs into lines of at most `maxWidth` points. Breaks at spaces; a long word breaks by characters. */
export function wrapRuns(runs: readonly PdfRun[], maxWidth: number): PdfLine[] {
  const tokens: Token[] = []
  for (const run of runs) {
    // Only ASCII white space breaks a line: a no-break space (U+00A0) keeps "93,1 %" together.
    for (const part of run.text.split(/([ \t\n\r]+)/)) {
      if (!part) continue
      const space = /^[ \t\n\r]+$/.test(part)
      const text = space ? ' ' : part
      const token = { text, style: run.style, space, width: textWidth(text, run.style) }
      if (!space && token.width > maxWidth) tokens.push(...splitWord(token, maxWidth))
      else tokens.push(token)
    }
  }
  const lines: Token[][] = []
  let line: Token[] = []
  let width = 0
  let pendingSpace: Token | null = null
  for (const token of tokens) {
    if (token.space) {
      if (line.length) pendingSpace = token
      continue
    }
    const extra = (pendingSpace?.width ?? 0) + token.width
    if (line.length && width + extra > maxWidth) {
      lines.push(line)
      line = [token]
      width = token.width
    }
    else {
      if (pendingSpace && line.length) line.push(pendingSpace)
      line.push(token)
      width += line.length === 1 ? token.width : extra
    }
    pendingSpace = null
  }
  if (line.length) lines.push(line)
  return lines.map((tokensOfLine) => {
    const out: PdfLine = { runs: [], width: 0 }
    for (const token of tokensOfLine) {
      const last = out.runs.at(-1)
      if (last && last.style === token.style) last.text += token.text
      else out.runs.push({ text: token.text, style: token.style, x: out.width })
      out.width += token.width
    }
    return out
  })
}

const num = (n: number) => {
  const r = Math.round(n * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}
function rgb(hex: string | undefined): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '#000000')
  if (!m) return '0 0 0'
  return [m[1], m[2], m[3]].map(h => num(Number.parseInt(h!, 16) / 255)).join(' ')
}

/** PDF literal string of WinAnsi bytes, with the escapes of the PDF syntax. */
function pdfString(bytes: readonly number[]): string {
  let out = '('
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5C) out += `\\${String.fromCharCode(b)}`
    else out += String.fromCharCode(b)
  }
  return `${out})`
}

export interface PdfShapeStyle { fill?: string, stroke?: string, lineWidth?: number, dash?: readonly number[], radius?: number }

/** One page. Every method takes top-left coordinates in points. */
export class PdfPage {
  readonly ops: string[] = []
  constructor(readonly width: number, readonly height: number) {}

  private paint(style: PdfShapeStyle): string {
    if (style.fill && style.stroke) return 'B'
    return style.fill ? 'f' : 'S'
  }

  private open(style: PdfShapeStyle): void {
    this.ops.push('q')
    if (style.fill) this.ops.push(`${rgb(style.fill)} rg`)
    if (style.stroke) this.ops.push(`${rgb(style.stroke)} RG`, `${num(style.lineWidth ?? 1)} w`)
    if (style.dash?.length) this.ops.push(`[${style.dash.map(num).join(' ')}] 0 d`)
  }

  /** Rectangle, optionally with rounded corners. */
  rect(x: number, y: number, w: number, h: number, style: PdfShapeStyle): void {
    if (w <= 0 || h <= 0) return
    this.open(style)
    const r = Math.min(style.radius ?? 0, w / 2, h / 2)
    const top = this.height - y
    if (r > 0) {
      const k = 0.5523 * r
      const bottom = top - h
      this.ops.push(
        `${num(x + r)} ${num(top)} m`,
        `${num(x + w - r)} ${num(top)} l`,
        `${num(x + w - r + k)} ${num(top)} ${num(x + w)} ${num(top - r + k)} ${num(x + w)} ${num(top - r)} c`,
        `${num(x + w)} ${num(bottom + r)} l`,
        `${num(x + w)} ${num(bottom + r - k)} ${num(x + w - r + k)} ${num(bottom)} ${num(x + w - r)} ${num(bottom)} c`,
        `${num(x + r)} ${num(bottom)} l`,
        `${num(x + r - k)} ${num(bottom)} ${num(x)} ${num(bottom + r - k)} ${num(x)} ${num(bottom + r)} c`,
        `${num(x)} ${num(top - r)} l`,
        `${num(x)} ${num(top - r + k)} ${num(x + r - k)} ${num(top)} ${num(x + r)} ${num(top)} c`,
        'h',
      )
    }
    else {
      this.ops.push(`${num(x)} ${num(top - h)} ${num(w)} ${num(h)} re`)
    }
    this.ops.push(this.paint(style), 'Q')
  }

  line(x1: number, y1: number, x2: number, y2: number, color: string, width: number, dash?: readonly number[]): void {
    this.open({ stroke: color, lineWidth: width, dash })
    this.ops.push(`${num(x1)} ${num(this.height - y1)} m`, `${num(x2)} ${num(this.height - y2)} l`, 'S', 'Q')
  }

  /**
   * Path in local units with the y axis down (like SVG), placed at (x, y) and scaled by `scale`.
   * `lineJoin`: 0 miter, 1 round, 2 bevel.
   */
  path(commands: readonly PdfPathCommand[], at: { x: number, y: number, scale: number }, style: PdfShapeStyle & { lineJoin?: 0 | 1 | 2 }): void {
    this.open(style)
    this.ops.push(`${num(at.scale)} 0 0 ${num(-at.scale)} ${num(at.x)} ${num(this.height - at.y)} cm`)
    if (style.lineJoin !== undefined) this.ops.push(`${style.lineJoin} j`)
    for (const c of commands) {
      if (c[0] === 'M') this.ops.push(`${num(c[1])} ${num(c[2])} m`)
      else if (c[0] === 'L') this.ops.push(`${num(c[1])} ${num(c[2])} l`)
      else if (c[0] === 'C') this.ops.push(`${c.slice(1).map(v => num(v as number)).join(' ')} c`)
      else this.ops.push('h')
    }
    this.ops.push(this.paint(style), 'Q')
  }

  /** One run of text. `y` is the baseline. */
  text(x: number, y: number, text: string, style: PdfTextStyle): void {
    const bytes = toWinAnsi(text)
    if (!bytes.length) return
    this.ops.push(
      'BT',
      `/${FONT_RESOURCE[style.font ?? 'regular']} ${num(style.size)} Tf`,
      `${rgb(style.color)} rg`,
      `${num(style.charSpacing ?? 0)} Tc`,
      `1 0 0 1 ${num(x)} ${num(this.height - y)} Tm`,
      `${pdfString(bytes)} Tj`,
      'ET',
    )
  }

  /** A wrapped line at `x`, baseline `y`. */
  textLine(x: number, y: number, line: PdfLine): void {
    for (const run of line.runs) this.text(x + run.x, y, run.text, run.style)
  }
}

export interface PdfInfo { title: string, producer?: string, createdAt?: Date }

/** UTF-16BE hex string with a byte order mark: any Unicode text in the document information. */
function pdfUnicodeString(text: string): string {
  const units = [0xFEFF, ...[...text].flatMap((c) => {
    const cp = c.codePointAt(0) ?? 63
    if (cp < 0x10000) return [cp]
    const v = cp - 0x10000
    return [0xD800 + Math.floor(v / 0x400), 0xDC00 + (v % 0x400)]
  })]
  return `<${units.map(u => u.toString(16).padStart(4, '0').toUpperCase()).join('')}>`
}

function pdfDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `(D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z)`
}

/** A document of A4 pages. `maxPages` bounds the work: one more page throws `PdfLimitError`. */
export class PdfDocument {
  readonly pages: PdfPage[] = []
  constructor(private readonly options: { maxPages: number, compress?: boolean }) {}

  addPage(): PdfPage {
    if (this.pages.length >= this.options.maxPages) throw new PdfLimitError(`PDF over ${this.options.maxPages} pages`)
    const page = new PdfPage(PDF_A4.width, PDF_A4.height)
    this.pages.push(page)
    return page
  }

  /** The PDF file. Object order: catalog, page tree, 2 fonts, information, then a page and its content per page. */
  toBytes(info: PdfInfo): Uint8Array {
    const compress = this.options.compress ?? true
    const objects: (string | Buffer)[] = []
    const n = this.pages.length
    const pageId = (i: number) => 6 + i * 2
    objects.push('<< /Type /Catalog /Pages 2 0 R >>')
    objects.push(`<< /Type /Pages /Kids [${this.pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] /Count ${n} >>`)
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    objects.push(`<< /Title ${pdfUnicodeString(info.title)} /Producer ${pdfUnicodeString(info.producer ?? 'GC-HUB')}${info.createdAt ? ` /CreationDate ${pdfDate(info.createdAt)}` : ''} >>`)
    this.pages.forEach((page, i) => {
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Contents ${pageId(i) + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`)
      const content = Buffer.from(page.ops.join('\n'), 'latin1')
      const data = compress ? deflateSync(content) : content
      objects.push(Buffer.concat([
        Buffer.from(`<< /Length ${data.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`, 'latin1'),
        data,
        Buffer.from('\nendstream', 'latin1'),
      ]))
    })
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')]
    let length = chunks[0]!.length
    const offsets: number[] = []
    objects.forEach((object, i) => {
      offsets.push(length)
      const body = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof object === 'string' ? Buffer.from(object, 'latin1') : object, Buffer.from('\nendobj\n', 'latin1')])
      chunks.push(body)
      length += body.length
    })
    const xref = [
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
      ...offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`),
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ].join('')
    chunks.push(Buffer.from(xref, 'latin1'))
    return new Uint8Array(Buffer.concat(chunks))
  }
}
