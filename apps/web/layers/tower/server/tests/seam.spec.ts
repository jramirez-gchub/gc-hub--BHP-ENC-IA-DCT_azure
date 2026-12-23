// Guards the seam of the in-memory data (ADR 0013, ADR 0020): only the owner of a field writes it.
// Rule A: the durable fields of `TowerState` change only in `applyStateChange()` (utils/tower-data.ts).
// Rule B: the fields of `TowerStore` change only inside the class (store/store.ts). Other files call its methods.
// The COMPILER enforces both rules: `towerState()` gives a deeply read-only view of the durable fields
// (`TowerStateView`), and the fields of the store are private (`#`) behind getters with read-only types. The function
// `writesThatDoNotCompile` below proves it in the typecheck. The line scan stays as a second guard, and a scan
// checks that no other production file names the mutable type `TowerState` (a cast would open the state again).
// What the compiler does not see (TypeScript does not check `readonly` when a value is assigned to a mutable type, and
// the store elements are read-only one level deep only) is listed in `writesThatStillCompile`.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { TowerStore, StoredFinding } from '../store/store'
import { DURABLE_STATE_FIELDS, towerState } from '../utils/tower-data'

interface SeamRule {
  id: 'A' | 'B'
  /** Receivers that hold the state, as a regular expression source. */
  receiver: string
  /** Fields that only the owner file may write. */
  fields: readonly string[]
  /** The one production file that may write the fields, relative to the server folder. */
  owner: string
}

/** Durable fields of `TowerState` (utils/tower-data.ts): the same list as the read-only view. */
const DURABLE_FIELDS = DURABLE_STATE_FIELDS

/** Public fields of `TowerStore` (store/store.ts). Private `#` fields and getters cannot be written from outside. */
const STORE_FIELDS = [
  'inventory', 'zonesById', 'zones', 'points', 'presence', 'pendingStates', 'findings', 'findingsById', 'evidence',
  'replacedPeriods', 'evictedUsers', 'outages', 'healthLog', 'samples', 'latestTelemetry', 'incidents', 'maintenance',
  'seedAudit', 'seedScopes', 'knownUsers', 'snapshots', 'snapshotReceipts', 'snapshotSchedule', 'ptzPositions',
  'seed', 'liveDataAsOf', 'refused', 'eventTypes',
] as const

const RULE_A: SeamRule = { id: 'A', receiver: String.raw`(?<![\w.])state|towerState\(\)`, fields: DURABLE_FIELDS, owner: 'utils/tower-data.ts' }
const RULE_B: SeamRule = { id: 'B', receiver: String.raw`(?<![\w.])(?:ds|d|store|next)|towerStore\(\)`, fields: STORE_FIELDS, owner: 'store/store.ts' }
const RULES = [RULE_A, RULE_B]

const MUTATING_METHODS = ['set', 'add', 'delete', 'clear', 'push', 'unshift', 'splice', 'pop', 'shift', 'sort', 'reverse']

/**
 * Lines that write a field of the rule: `X.f = `, `X.f ??= `, `X.f += `, `X.f.length = `, `X.f[k] = `, `X.f.set(`,
 * `Object.assign(X.f`, `delete X.f`, also with a non-null assertion (`X.f!.set(`), a nested field or element
 * (`X.f.get(id)!.g = `, `X.f!.g.set(`), and a destructuring of the fields from the receiver (`const { f } = X`). Comparisons (`==`, `===`, `!=`, `<=`, `=>`) and reads do not match.
 */
function writePattern(rule: SeamRule): RegExp {
  // The field, then a chain of nested fields, indexes and `get(...)` calls, each with an optional `!`.
  const target = `(?:${rule.receiver})\\.(?:${rule.fields.join('|')})\\b!?(?:(?:\\.\\w+|\\[[^\\]]*\\]|\\.get\\([^()]*\\))!?)*`
  const destructuring = String.raw`\{[^}]*\b(?:${rule.fields.join('|')})\b[^}]*\}\s*=\s*(?:${rule.receiver})\s*(?:[;)]|$)`
  const shape = [
    String.raw`(?:\.length)?\s*(?:\?\?|\|\||&&|[-+*/%])?=(?![=>])`,
    String.raw`\[[^\]]*\]\s*=(?![=>])`,
    String.raw`\.(?:${MUTATING_METHODS.join('|')})\(`,
  ].join('|')
  return new RegExp(`${target}(?:${shape})|\\bObject\\.assign\\(\\s*${target}|\\bdelete\\s+${target}|${destructuring}`)
}

/** Returns the lines of `lines` that write a field of `rule`. Comment lines are skipped. Line numbers start at 1. */
function detectSeamWrites(lines: readonly string[], rule: SeamRule): { line: number, text: string }[] {
  const pattern = writePattern(rule)
  return lines.flatMap((text, index) => (/^\s*(\/\/|\/\*|\*)/.test(text) || !pattern.test(text) ? [] : [{ line: index + 1, text: text.trim() }]))
}

/** Known hits that are justified. Prefer no entry: each one needs a reason. */
const ALLOWLIST: { file: string, text: string, reason: string }[] = []

const SERVER = fileURLToPath(new URL('..', import.meta.url))
const relativePath = (file: string) => relative(SERVER, file).split(sep).join('/')
const PRODUCTION_FILES = readdirSync(SERVER, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile() && /\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name))
  .map(e => join(e.parentPath, e.name))
  .filter(file => !relativePath(file).split('/').includes('tests'))

/**
 * Compile-time guard: every statement is a write that must NOT compile. The function never runs; the typecheck of CI
 * reads it. If a type becomes writable again, the `@ts-expect-error` above the statement fails the typecheck.
 */
function writesThatDoNotCompile(ds: TowerStore, finding: StoredFinding, d: TowerStore = ds): void {
  const s = towerState()
  // @ts-expect-error rule A: a write through an alias of the state
  s.scopes.set('u', 'all')
  const { preserved } = towerState()
  // @ts-expect-error rule A: a write through a destructured field
  preserved.add(finding.id)
  // @ts-expect-error rule A: a write after a non-null assertion
  towerState().zones!.drafts.set('P-01', [])
  // @ts-expect-error rule A: a nested write of an element
  towerState().audit[0]!.result = 'ok'
  // @ts-expect-error rule A: a nested write of a value of a map
  towerState().reviews.get(finding.id)!.status = 'confirmed'
  // @ts-expect-error rule A: a nested array of a value
  towerState().schedules![0]!.recipients.push('role:x')
  // @ts-expect-error rule A: a whole field
  towerState().incidents = []
  // @ts-expect-error rule B: a write with the receiver `d`
  d.findings.push(finding)
  // @ts-expect-error rule B: a nested write of an element of a map
  ds.findingsById.get(finding.id)!.closedAt = null
  // @ts-expect-error rule B: a field of the store
  ds.liveDataAsOf = 1
  const { evidence } = ds
  // @ts-expect-error rule B: a write through a destructured field
  evidence.delete(finding.id)
  // @ts-expect-error rule B: a field of an element that a method returns
  ds.evidenceOf(finding.id).stored = {}
  // @ts-expect-error rule B: a field of the presence
  ds.presenceOf('P-01').live = true
}

/**
 * NOT covered by the compiler (and only partly by the line scan): kept here so the list stays honest. Each statement
 * compiles today. The store keeps its elements read-only one level deep only, and TypeScript does not check `readonly`
 * when a value is assigned to a mutable type.
 */
function writesThatStillCompile(ds: TowerStore, finding: StoredFinding): void {
  // Rule B, two levels deep: a nested object or collection of a store element.
  ds.evidenceOf(finding.id).stored.clip = { file: 'x', at: 'y' }
  ds.inventory.get('P-01')!.data.cameras.length = 0
  ds.presenceOf('P-01').cameras.set('P-01-PAN-1', false)
  // Rules A and B: a read-only value assigned to a mutable type, then written.
  const own: StoredFinding = ds.findingsById.get(finding.id)!
  own.closedAt = null
}

describe('seam of the in-memory data (ADR 0020)', () => {
  it('has the compile-time guards (the typecheck checks them)', () => {
    expect(typeof writesThatDoNotCompile).toBe('function')
    expect(typeof writesThatStillCompile).toBe('function')
  })

  it('gives no request handler a function that replaces the state or the store (no such export in an auto-import folder)', async () => {
    // Nitro gives every export of `server/utils` to every handler. The replacement of the durable state is in
    // persistence/durable-state.ts, and its owner binds it once.
    const utils = readdirSync(join(SERVER, 'utils')).filter(name => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    const exported: string[] = []
    for (const name of utils) exported.push(...Object.keys(await import(/* @vite-ignore */ join(SERVER, 'utils', name)) as object))
    expect(exported.filter(name => /^(?:replace|swap|reset|bind|forget|empty)|DurableState$/.test(name))).toEqual([])
    const { bindDurableStateReplacer } = await import('../persistence/durable-state')
    expect(() => bindDurableStateReplacer(() => undefined)).toThrow(/already bound/)
  })

  it('replaces the durable fields of the state with a load, and keeps the ephemeral ones', async () => {
    const { emptyDurableState, replaceDurableState } = await import('../persistence/durable-state')
    const next = emptyDurableState()
    next.preserved.add('f-1')
    next.incidentSequence = 7
    const before = towerState()
    const locks = before.ptzLocks
    replaceDurableState(next)
    expect(towerState().preserved).toBe(next.preserved)
    expect(towerState().incidentSequence).toBe(7)
    expect(towerState().ptzLocks).toBe(locks)
    replaceDurableState(emptyDurableState())
    expect(Object.keys(emptyDurableState()).sort()).toEqual([...DURABLE_STATE_FIELDS].sort())
  })

  it('names the mutable state type `TowerState` only in its owner file (no cast opens the state again)', () => {
    const offenders = PRODUCTION_FILES.flatMap((file) => {
      const rel = relativePath(file)
      if (rel === RULE_A.owner) return []
      return readFileSync(file, 'utf8').split(/\r?\n/)
        .flatMap((text, index) => (!/^\s*(\/\/|\/\*|\*)/.test(text) && /\bTowerState\b/.test(text) ? [`${rel}:${index + 1}: ${text.trim()}`] : []))
    })
    expect(offenders).toEqual([])
  })

  it('writes the durable state only in its owner file (rules A and B)', () => {
    expect(PRODUCTION_FILES.length, 'the scan found no production files').toBeGreaterThan(0)
    const offenders = RULES.flatMap(rule => PRODUCTION_FILES.flatMap((file) => {
      const rel = relativePath(file)
      if (rel === rule.owner) return []
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      return detectSeamWrites(lines, rule)
        .filter(hit => !ALLOWLIST.some(entry => entry.file === rel && entry.text === hit.text))
        .map(hit => `rule ${rule.id}: ${rel}:${hit.line}: ${hit.text}`)
    }))
    expect(offenders).toEqual([])
  })

  it('flags the sample writes, and no read or comparison, so the scan above can be trusted', () => {
    const samples: { rule: SeamRule, text: string, flagged: boolean }[] = [
      // Rule A: bad
      { rule: RULE_A, text: '  state.reviews.set(id, review)', flagged: true },
      { rule: RULE_A, text: '  towerState().audit.unshift(entry)', flagged: true },
      { rule: RULE_A, text: '  towerState().incidentSequence = 5', flagged: true },
      { rule: RULE_A, text: '  state.zones ??= null', flagged: true },
      { rule: RULE_A, text: '  state.exportSequence = { year: 2026, last: 1 }', flagged: true },
      { rule: RULE_A, text: '  state.scopes.length = 0', flagged: true },
      { rule: RULE_A, text: '  Object.assign(state.rules, next)', flagged: true },
      { rule: RULE_A, text: '  state.preserved.delete(id)', flagged: true },
      { rule: RULE_A, text: '  towerState().zones!.drafts.set(id, zones)', flagged: true },
      { rule: RULE_A, text: '  towerState().rules!.push(rule)', flagged: true },
      { rule: RULE_A, text: '  const { preserved } = towerState()', flagged: true },
      { rule: RULE_A, text: '  const { reviews, scopes } = state;', flagged: true },
      // Rule A: good
      { rule: RULE_A, text: '  if (state.reviews.get(id) === undefined) return', flagged: false },
      { rule: RULE_A, text: '  if (state.zones == null) return', flagged: false },
      { rule: RULE_A, text: '  if (state.rules === null) return', flagged: false },
      { rule: RULE_A, text: '  const n = state.audit.length', flagged: false },
      { rule: RULE_A, text: '  const scope = towerState().scopes.get(sub)', flagged: false },
      { rule: RULE_A, text: '  state.ptzLocks.set(id, lock)', flagged: false },
      { rule: RULE_A, text: '  state.findings.push(finding)', flagged: false },
      { rule: RULE_A, text: '  // state.reviews.set(id, review)', flagged: false },
      { rule: RULE_A, text: '  const { ptzLocks } = towerState()', flagged: false },
      { rule: RULE_A, text: '  const { reviews } = towerState().x', flagged: false },
      // Rule B: bad
      { rule: RULE_B, text: '  ds.findings.push(finding)', flagged: true },
      { rule: RULE_B, text: '  towerStore().evidence.delete(key)', flagged: true },
      { rule: RULE_B, text: '  next.points[0] = point', flagged: true },
      { rule: RULE_B, text: '  store.zonesById.set(id, zone)', flagged: true },
      { rule: RULE_B, text: '  ds.replacedPeriods += 1', flagged: true },
      { rule: RULE_B, text: '  ds.liveDataAsOf = now', flagged: true },
      { rule: RULE_B, text: '  d.evidence.set(id, record)', flagged: true },
      { rule: RULE_B, text: '  ds.zones!.push(zone)', flagged: true },
      { rule: RULE_B, text: '  const { findings } = ds', flagged: true },
      { rule: RULE_B, text: '  ds.findingsById.get(id)!.closedAt = at', flagged: true },
      { rule: RULE_B, text: '  ds.inventory.get(id)!.data.cameras.push(camera)', flagged: true },
      { rule: RULE_B, text: '  ds.points[0]!.name = name', flagged: true },
      // Rule B: good
      { rule: RULE_B, text: '  ds.findings.filter(f => f.id === id)', flagged: false },
      { rule: RULE_B, text: '  if (towerStore().seed === null) return', flagged: false },
      { rule: RULE_B, text: '  const hit = store.points.find(p => p.id === id)', flagged: false },
      { rule: RULE_B, text: '  ds.findings.length >= 0', flagged: false },
      { rule: RULE_B, text: '  ds.dataAsOfMs != null', flagged: false },
      { rule: RULE_B, text: '  ds.inventory.get(id)?.data', flagged: false },
      { rule: RULE_B, text: '  const n = d.findings.length', flagged: false },
      { rule: RULE_B, text: '  const { now } = ds', flagged: false },
      { rule: RULE_B, text: '  if (ds.findingsById.get(id)!.closedAt === at) return', flagged: false },
      { rule: RULE_B, text: '  const cameras = ds.inventory.get(id)!.data.cameras.filter(c => c.ptz)', flagged: false },
    ]
    for (const sample of samples) {
      const flagged = detectSeamWrites([sample.text], sample.rule).length > 0
      expect(flagged, `rule ${sample.rule.id}: ${sample.text}`).toBe(sample.flagged)
    }
  })
})
