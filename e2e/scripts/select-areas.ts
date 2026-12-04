// Selects the browser-test areas from the changed files (ADR 0031). Node 24 runs this file as is (type stripping).
// Usage:  node e2e/scripts/select-areas.ts --diff <base> <head>   changed paths from git
//         node e2e/scripts/select-areas.ts --all                  every area (full suite)
//         node e2e/scripts/select-areas.ts                        one changed path per line from stdin
// Output (stdout): `areas=all`, `areas=none` or `areas=@p2 @p5`, and `grep=` with the regex for `playwright test --grep`.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export interface ImpactRule { paths: string[], areas: 'all' | 'none' | string[], why?: string, fallback?: boolean }
export interface ImpactMap { areas: string[], rules: ImpactRule[] }
export type Selection = { kind: 'all' } | { kind: 'none' } | { kind: 'areas', areas: string[] }

export const IMPACT_MAP_URL = new URL('../impact-map.json', import.meta.url)

export function loadImpactMap(): ImpactMap {
  return JSON.parse(readFileSync(IMPACT_MAP_URL, 'utf8')) as ImpactMap
}

/** Glob to RegExp: `**` any folders, `*` any part of a name, `[[]` and `[]]` a literal bracket. Nothing else is special. */
export function globToRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) { out += '(?:.*/)?'; i += 2 }
    else if (glob.startsWith('**', i)) { out += '.*'; i += 1 }
    else if (glob[i] === '*') out += '[^/]*'
    else if (glob.startsWith('[[]', i)) { out += '\\['; i += 2 }
    else if (glob.startsWith('[]]', i)) { out += '\\]'; i += 2 }
    else out += glob[i]!.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

/** The first rule whose glob matches the path, or undefined (an unknown path). */
export function ruleOf(map: ImpactMap, path: string): ImpactRule | undefined {
  return map.rules.find(rule => rule.paths.some(glob => globToRegExp(glob).test(path)))
}

export function selectAreas(map: ImpactMap, paths: readonly string[]): Selection {
  const areas = new Set<string>()
  for (const path of paths) {
    if (!path) continue
    const rule = ruleOf(map, path)
    // An unknown path selects every area: a new folder is tested until someone maps it.
    if (!rule || rule.areas === 'all') return { kind: 'all' }
    if (rule.areas === 'none') continue
    for (const area of rule.areas) areas.add(area)
  }
  return areas.size ? { kind: 'areas', areas: map.areas.filter(area => areas.has(area)) } : { kind: 'none' }
}

/** Regex of `playwright test --grep`: every test whose title has one of the tags. Empty for the full suite. */
export function grepOf(selection: Selection): string {
  return selection.kind === 'areas' ? selection.areas.map(area => `${area}\\b`).join('|') : ''
}

export function format(selection: Selection): string {
  const areas = selection.kind === 'areas' ? selection.areas.join(' ') : selection.kind
  return `areas=${areas}\ngrep=${grepOf(selection)}\n`
}

if (import.meta.main) {
  const [flag, base, head] = process.argv.slice(2)
  const map = loadImpactMap()
  let selection: Selection
  if (flag === '--all') selection = { kind: 'all' }
  else if (flag === '--diff' && base && head) {
    // --no-renames: a file moved out of a folder must still select the areas of that folder.
    const out = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', base, head], { encoding: 'utf8' })
    selection = selectAreas(map, out.split('\n'))
  }
  else if (flag === undefined) selection = selectAreas(map, readFileSync(0, 'utf8').split('\n'))
  else {
    process.stderr.write('Usage: select-areas.ts [--all | --diff <base> <head>]\n')
    process.exit(2)
  }
  process.stdout.write(format(selection))
}
