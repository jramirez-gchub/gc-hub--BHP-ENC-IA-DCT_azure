// Minimal PDF 1.4 writer for the mock reports: one A4 page of text with a standard font.
// No dependency. Real reports will come from the report service (out of this plan).

/** Text for a PDF string: Latin-1 only, with the PDF escapes. Other characters become "?". */
function pdfText(text: string): string {
  return [...text].map((char) => {
    const code = char.codePointAt(0) ?? 63
    if (char === '\\' || char === '(' || char === ')') return `\\${char}`
    if (code < 32 || code > 255) return '?'
    return char
  }).join('')
}

/** Builds a one-page PDF. The first line is the title. Max 48 lines. */
export function simplePdf(lines: readonly string[]): Uint8Array {
  const rows = lines.slice(0, 48)
  const content = [
    'BT',
    '/F1 16 Tf',
    '56 780 Td',
    `(${pdfText(rows[0] ?? '')}) Tj`,
    '/F1 11 Tf',
    ...rows.slice(1).map(line => `0 -18 Td (${pdfText(line)}) Tj`),
    'ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(body, 'latin1'))
}
