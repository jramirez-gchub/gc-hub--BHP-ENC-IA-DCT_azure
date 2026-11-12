/** Static files of the console. Only the files of this fixed map are served: no path is ever built from the request. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const CONSOLE_DIR = fileURLToPath(new URL('../../console/', import.meta.url))

interface StaticFile { file: string, type: string }

const HTML = 'text/html; charset=utf-8'
const JS = 'text/javascript; charset=utf-8'
const CSS = 'text/css; charset=utf-8'

export const STATIC_FILES: ReadonlyMap<string, StaticFile> = new Map([
  ['/', { file: 'index.html', type: HTML }],
  ['/index.html', { file: 'index.html', type: HTML }],
  ['/styles.css', { file: 'styles.css', type: CSS }],
  ['/js/main.js', { file: 'js/main.js', type: JS }],
  ['/js/api.js', { file: 'js/api.js', type: JS }],
  ['/js/dom.js', { file: 'js/dom.js', type: JS }],
  ['/js/actions.js', { file: 'js/actions.js', type: JS }],
  ['/js/store.js', { file: 'js/store.js', type: JS }],
  ['/js/theme.js', { file: 'js/theme.js', type: JS }],
  ['/js/map.js', { file: 'js/map.js', type: JS }],
  ['/js/cameras.js', { file: 'js/cameras.js', type: JS }],
  ['/js/freeview.js', { file: 'js/freeview.js', type: JS }],
  ['/js/panel.js', { file: 'js/panel.js', type: JS }],
  ['/js/findings.js', { file: 'js/findings.js', type: JS }],
  ['/js/faults-api.js', { file: 'js/faults-api.js', type: JS }],
  ['/js/faults.js', { file: 'js/faults.js', type: JS }],
  ['/js/guiones.js', { file: 'js/guiones.js', type: JS }],
  ['/js/reconciliation.js', { file: 'js/reconciliation.js', type: JS }],
])

export async function readStatic(pathname: string): Promise<{ body: Buffer, type: string } | null> {
  const entry = STATIC_FILES.get(pathname)
  if (!entry) return null
  try {
    return { body: await readFile(new URL(entry.file, `file://${CONSOLE_DIR}`)), type: entry.type }
  }
  catch {
    return null
  }
}
