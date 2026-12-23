// Requirement coverage of the browser tests (ADR 0031). Node 24 runs this file as is.
// Usage: node e2e/scripts/coverage.ts   prints a Markdown table: the interface requirements of the matrix and the tests
// that declare them with `req(...)`.
import { readdirSync, readFileSync } from 'node:fs'

const ROOT = new URL('../../', import.meta.url)
const MATRIX = new URL('docs/requerimientos/ola1/matriz_trazabilidad.csv', ROOT)
const TESTS = new URL('e2e/tests/', ROOT)
/** Groups of requirements that the screens show (03_pantallas.md): the others are hardware, contract or operation. */
export const UI_PREFIXES = ['VIS', 'PUB', 'DET', 'KPI', 'DAT', 'SEG', 'PRI'] as const

/** Requirement IDs of the matrix (first CSV column), in file order. */
export function matrixIds(): string[] {
  return readFileSync(MATRIX, 'utf8').split('\n').slice(1).map(line => line.split(',')[0]!.trim()).filter(id => /^[A-Z]+-\d+$/.test(id))
}

/** Requirement IDs that each test file declares with `req('A-01', 'B-02')`. */
export function declaredIds(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const file of readdirSync(TESTS).filter(f => f.endsWith('.e2e.ts')).sort()) {
    const source = readFileSync(new URL(file, TESTS), 'utf8')
    for (const call of source.matchAll(/req\(([^)]*)\)/g)) {
      for (const [, id] of call[1]!.matchAll(/'([A-Z]+-\d+)'/g)) {
        if (!out.has(id!)) out.set(id!, new Set())
        out.get(id!)!.add(file)
      }
    }
  }
  return out
}

if (import.meta.main) {
  const declared = declaredIds()
  const ui = matrixIds().filter(id => UI_PREFIXES.some(prefix => id.startsWith(`${prefix}-`)))
  const covered = ui.filter(id => declared.has(id))
  const lines = ['| Requisito | Pruebas |', '| --- | --- |', ...ui.map(id => `| ${id} | ${[...declared.get(id) ?? []].join(', ') || '—'} |`)]
  process.stdout.write(`${lines.join('\n')}\n\nRequisitos de interfaz con prueba: ${covered.length} de ${ui.length}.\n`)
}
