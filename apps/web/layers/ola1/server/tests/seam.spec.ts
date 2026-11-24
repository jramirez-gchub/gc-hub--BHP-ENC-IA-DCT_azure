// Guards the seam of the in-memory data (ADR 0013, ADR 0020): only the owner of a field writes it.
// Rule A: the durable fields of `Ola1State` change only in `applyStateChange()` (utils/ola1-data.ts).
// Rule B: the fields of `Ola1Store` change only inside the class (store/store.ts). Other files call its methods.
// The scan reads one line at a time: a write split over several lines is not detected.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface SeamRule {
  id: 'A' | 'B'
  /** Receivers that hold the state, as a regular expression source. */
  receiver: string
  /** Fields that only the owner file may write. */
  fields: readonly string[]
  /** The one production file that may write the fields, relative to the server folder. */
  owner: string
}

/** Durable fields of `Ola1State` (utils/ola1-data.ts). `incidentSequence` is listed because it exists in the type. */
const DURABLE_FIELDS = [
  'reviews', 'extraTrace', 'preserved', 'incidents', 'audit', 'reports', 'schedules', 'scheduleVersions',
  'zones', 'rules', 'scopes', 'exportSequence', 'incidentSequence',
] as const

/** Public fields of `Ola1Store` (store/store.ts). Private `#` fields and getters cannot be written from outside. */
const STORE_FIELDS = [
  'inventory', 'zonesById', 'zones', 'points', 'presence', 'pendingStates', 'findings', 'findingsById', 'evidence',
  'replacedPeriods', 'evictedUsers', 'outages', 'healthLog', 'samples', 'latestTelemetry', 'incidents', 'maintenance',
  'seedAudit', 'seedScopes', 'knownUsers', 'snapshots', 'snapshotReceipts', 'snapshotSchedule', 'ptzPositions',
  'seed', 'liveDataAsOf', 'refused', 'eventTypes',
] as const

const RULE_A: SeamRule = { id: 'A', receiver: String.raw`(?<![\w.])state|ola1State\(\)`, fields: DURABLE_FIELDS, owner: 'utils/ola1-data.ts' }
const RULE_B: SeamRule = { id: 'B', receiver: String.raw`(?<![\w.])(?:ds|store|next)|ola1Store\(\)`, fields: STORE_FIELDS, owner: 'store/store.ts' }
const RULES = [RULE_A, RULE_B]

const MUTATING_METHODS = ['set', 'add', 'delete', 'clear', 'push', 'unshift', 'splice', 'pop', 'shift', 'sort', 'reverse']

/**
 * Lines that write a field of the rule: `X.f = `, `X.f ??= `, `X.f += `, `X.f.length = `, `X.f[k] = `, `X.f.set(`,
 * `Object.assign(X.f`, `delete X.f`. Comparisons (`==`, `===`, `!=`, `<=`, `=>`) and reads do not match.
 */
function writePattern(rule: SeamRule): RegExp {
  const target = `(?:${rule.receiver})\\.(?:${rule.fields.join('|')})\\b`
  const shape = [
    String.raw`(?:\.length)?\s*(?:\?\?|\|\||&&|[-+*/%])?=(?![=>])`,
    String.raw`\[[^\]]*\]\s*=(?![=>])`,
    String.raw`\.(?:${MUTATING_METHODS.join('|')})\(`,
  ].join('|')
  return new RegExp(`${target}(?:${shape})|\\bObject\\.assign\\(\\s*${target}|\\bdelete\\s+${target}`)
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

describe('seam of the in-memory data (ADR 0020)', () => {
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
      { rule: RULE_A, text: '  ola1State().audit.unshift(entry)', flagged: true },
      { rule: RULE_A, text: '  ola1State().incidentSequence = 5', flagged: true },
      { rule: RULE_A, text: '  state.zones ??= null', flagged: true },
      { rule: RULE_A, text: '  state.exportSequence = { year: 2026, last: 1 }', flagged: true },
      { rule: RULE_A, text: '  state.scopes.length = 0', flagged: true },
      { rule: RULE_A, text: '  Object.assign(state.rules, next)', flagged: true },
      { rule: RULE_A, text: '  state.preserved.delete(id)', flagged: true },
      // Rule A: good
      { rule: RULE_A, text: '  if (state.reviews.get(id) === undefined) return', flagged: false },
      { rule: RULE_A, text: '  if (state.zones == null) return', flagged: false },
      { rule: RULE_A, text: '  if (state.rules === null) return', flagged: false },
      { rule: RULE_A, text: '  const n = state.audit.length', flagged: false },
      { rule: RULE_A, text: '  const scope = ola1State().scopes.get(sub)', flagged: false },
      { rule: RULE_A, text: '  state.ptzLocks.set(id, lock)', flagged: false },
      { rule: RULE_A, text: '  state.findings.push(finding)', flagged: false },
      { rule: RULE_A, text: '  // state.reviews.set(id, review)', flagged: false },
      // Rule B: bad
      { rule: RULE_B, text: '  ds.findings.push(finding)', flagged: true },
      { rule: RULE_B, text: '  ola1Store().evidence.delete(key)', flagged: true },
      { rule: RULE_B, text: '  next.points[0] = point', flagged: true },
      { rule: RULE_B, text: '  store.zonesById.set(id, zone)', flagged: true },
      { rule: RULE_B, text: '  ds.replacedPeriods += 1', flagged: true },
      { rule: RULE_B, text: '  ds.liveDataAsOf = now', flagged: true },
      // Rule B: good
      { rule: RULE_B, text: '  ds.findings.filter(f => f.id === id)', flagged: false },
      { rule: RULE_B, text: '  if (ola1Store().seed === null) return', flagged: false },
      { rule: RULE_B, text: '  const hit = store.points.find(p => p.id === id)', flagged: false },
      { rule: RULE_B, text: '  ds.findings.length >= 0', flagged: false },
      { rule: RULE_B, text: '  ds.dataAsOfMs != null', flagged: false },
      { rule: RULE_B, text: '  ds.inventory.get(id)?.data', flagged: false },
    ]
    for (const sample of samples) {
      const flagged = detectSeamWrites([sample.text], sample.rule).length > 0
      expect(flagged, `rule ${sample.rule.id}: ${sample.text}`).toBe(sample.flagged)
    }
  })
})
