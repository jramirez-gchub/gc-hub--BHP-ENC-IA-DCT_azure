/** Byte order mark: Excel reads a CSV as UTF-8 (accents) only when the file starts with it. */
export const CSV_BOM = '﻿'

/** Escapes a CSV cell and blocks formula injection in spreadsheet apps (=, +, -, @). */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** Rows -> CSV text: UTF-8 byte order mark, CRLF line ends (RFC 4180). */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return CSV_BOM + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
