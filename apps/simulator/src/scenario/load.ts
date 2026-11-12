import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { scenarioSchema } from './schema.ts'
import type { Scenario } from './schema.ts'

/** A scenario file larger than this is rejected before parsing. */
export const MAX_SCENARIO_BYTES = 1024 * 1024

export class ScenarioError extends Error {
  readonly issues: readonly string[]

  constructor(message: string, issues: readonly string[] = []) {
    super(issues.length > 0 ? `${message}: ${issues.join('; ')}` : message)
    this.name = 'ScenarioError'
    this.issues = issues
  }
}

/** Validates an already parsed JSON value. Throws `ScenarioError` with one line per issue. */
export function parseScenario(input: unknown): Scenario {
  const result = scenarioSchema.safeParse(input)
  if (!result.success) {
    throw new ScenarioError('invalid scenario', result.error.issues.map(formatIssue))
  }
  return result.data
}

/** Reads, size-checks, parses and validates a scenario JSON file. */
export async function loadScenarioFile(path: string): Promise<Scenario> {
  const info = await stat(path)
  if (!info.isFile()) throw new ScenarioError('scenario path is not a file')
  if (info.size > MAX_SCENARIO_BYTES) throw new ScenarioError(`scenario file is larger than ${MAX_SCENARIO_BYTES} bytes`)
  const text = await readFile(path, 'utf8')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new ScenarioError('scenario file is not valid JSON')
  }
  return parseScenario(json)
}

function formatIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.length > 0 ? issue.path.join('.') : '(root)'
  return `${path}: ${issue.message}`
}
