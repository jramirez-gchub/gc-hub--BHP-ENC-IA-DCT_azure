/**
 * Fault scripts ("guiones"): JSON files in `apps/simulator/guiones/`. A script names a scenario and lists steps
 * (a fault to start or a world action) at seconds of simulation time. `expect` is a list of Spanish notes for the
 * presenter. The scenario schema is not touched: a script only refers to a scenario by id.
 * The runner follows the tick of the simulation, so a paused simulation pauses the script too.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'
import type { Simulation } from '../runtime/simulation.ts'
import type { Scenario } from '../scenario/schema.ts'
import { LIMITS, lookNameSchema, PERSON_FLAGS, visibilitySchema } from '../scenario/schema.ts'
import type { World } from '../world/world.ts'
import type { FaultsApi } from './site-faults.ts'
import { FAULT_IDS } from './types.ts'

export const GUIONES_DIR = fileURLToPath(new URL('../../guiones/', import.meta.url))
export const MAX_SCRIPT_BYTES = 256 * 1024

const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/
const coord = z.number().min(-LIMITS.coord).max(LIMITS.coord)
const actor = z.number().int().min(1).max(LIMITS.maxActorId)
const at = z.number().min(0).max(7200)

const faultStep = z.strictObject({
  at,
  fault: z.enum(FAULT_IDS),
  params: z.record(z.string().max(40), z.union([z.number(), z.string().max(64)])).default({}),
})

const actionParams = {
  look: z.strictObject({ name: lookNameSchema, visibilityM: visibilitySchema.optional() }),
  person_flag: z.strictObject({ actor, flag: z.enum(PERSON_FLAGS), value: z.boolean() }),
  person_goto: z.strictObject({ actor, x: coord, y: coord }),
  person_enter_zone: z.strictObject({ actor, zoneId: z.string().regex(idPattern) }),
  stop_fault: z.strictObject({ fault: z.enum(FAULT_IDS), cameraId: z.string().regex(idPattern).optional() }),
  stop_all_faults: z.strictObject({}),
} as const
export const ACTIONS = Object.keys(actionParams) as (keyof typeof actionParams)[]

const actionStep = z.strictObject({
  at,
  action: z.enum(ACTIONS as [keyof typeof actionParams, ...(keyof typeof actionParams)[]]),
  params: z.record(z.string().max(40), z.unknown()).default({}),
})

export const scriptSchema = z.strictObject({
  id: z.string().regex(idPattern),
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(800),
  scenario: z.string().regex(idPattern),
  /** Seconds after which the script is over. Default: 5 s after its last step. Faults keep their own duration. */
  endAtSec: z.number().min(1).max(7200).optional(),
  steps: z.array(z.union([faultStep, actionStep])).max(100),
  expect: z.array(z.string().min(1).max(400)).max(20),
})
export type Script = z.infer<typeof scriptSchema>
type Step = Script['steps'][number]

export class ScriptError extends Error {
  override name = 'ScriptError'
  readonly code: 'not_found' | 'invalid_argument' | 'conflict'
  constructor(code: ScriptError['code'], message: string) {
    super(message)
    this.code = code
  }
}

/** Checks the step parameters against the schema of the fault or action. Throws `ScriptError`. */
export function validateScript(input: unknown, faults: Pick<FaultsApi, 'validate'>): Script {
  const parsed = scriptSchema.safeParse(input)
  if (!parsed.success) throw new ScriptError('invalid_argument', `invalid script: ${parsed.error.issues.slice(0, 3).map(i => i.path.join('.')).join(', ')}`)
  const script = parsed.data
  script.steps.forEach((step, index) => {
    try {
      if ('fault' in step) faults.validate(step.fault, step.params)
      else actionParams[step.action].parse(step.params)
    }
    catch {
      throw new ScriptError('invalid_argument', `invalid script: step ${index + 1} has invalid parameters`)
    }
  })
  return script
}

/** Loads every valid script of a folder. An invalid file is skipped and logged. Sorted by id. */
export async function loadScripts(dir: string, faults: Pick<FaultsApi, 'validate'>, log: Logger): Promise<Script[]> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
  }
  catch {
    return []
  }
  const scripts: Script[] = []
  for (const name of names) {
    try {
      const path = join(dir, name)
      if ((await stat(path)).size > MAX_SCRIPT_BYTES) throw new ScriptError('invalid_argument', 'too large')
      scripts.push(validateScript(JSON.parse(await readFile(path, 'utf8')), faults))
    }
    catch {
      log.warn('script file skipped', { file: name })
    }
  }
  return scripts
}

export interface ScriptInfo {
  id: string
  title: string
  description: string
  scenario: string
  steps: { at: number, kind: 'fault' | 'action', name: string }[]
  expect: string[]
}

export interface ScriptLogEntry {
  at: number
  name: string
  ok: boolean
  error: string | null
}

export interface ScriptStatus {
  state: 'idle' | 'running' | 'finished' | 'stopped'
  scriptId: string | null
  title: string | null
  elapsedSec: number
  endAtSec: number | null
  stepsDone: number
  stepsTotal: number
  nextAtSec: number | null
  expect: string[]
  log: ScriptLogEntry[]
}

export interface ScriptRunnerDeps {
  simulation: Simulation
  faults: FaultsApi
  scripts: () => Promise<readonly Script[]> | readonly Script[]
  loadScenario: (id: string) => Promise<Scenario | undefined>
  log: Logger
}

export class ScriptRunner {
  readonly #d: ScriptRunnerDeps
  #script: Script | null = null
  #steps: Step[] = []
  #done = 0
  #state: ScriptStatus['state'] = 'idle'
  #elapsed = 0
  #end = 0
  #log: ScriptLogEntry[] = []
  #resetting = false
  #chain: Promise<void> = Promise.resolve()
  readonly #off: (() => void)[] = []

  constructor(deps: ScriptRunnerDeps) {
    this.#d = deps
    this.#off.push(deps.simulation.onTick(world => this.onTick(world)))
    this.#off.push(deps.simulation.onReset(() => {
      // A reset the user asks for ends the script. The reset that the script makes itself does not.
      if (!this.#resetting && this.#state === 'running') this.#finish('stopped')
    }))
  }

  dispose(): void {
    for (const off of this.#off.splice(0)) off()
  }

  async list(): Promise<ScriptInfo[]> {
    return (await this.#d.scripts()).map(script => ({
      id: script.id,
      title: script.title,
      description: script.description,
      scenario: script.scenario,
      steps: [...script.steps].sort((a, b) => a.at - b.at).map(step => ({ at: step.at, kind: 'fault' in step ? 'fault' as const : 'action' as const, name: 'fault' in step ? step.fault : step.action })),
      expect: script.expect,
    }))
  }

  status(): ScriptStatus {
    const next = this.#state === 'running' ? this.#steps[this.#done] : undefined
    return {
      state: this.#state,
      scriptId: this.#script?.id ?? null,
      title: this.#script?.title ?? null,
      elapsedSec: Math.round(this.#elapsed * 10) / 10,
      endAtSec: this.#script === null ? null : this.#end,
      stepsDone: this.#done,
      stepsTotal: this.#steps.length,
      nextAtSec: next?.at ?? null,
      expect: this.#script?.expect ?? [],
      log: [...this.#log],
    }
  }

  /** Stops the faults, loads the scenario of the script, starts the simulation and follows the steps. */
  async start(id: string): Promise<ScriptStatus> {
    const script = (await this.#d.scripts()).find(s => s.id === id)
    if (script === undefined) throw new ScriptError('not_found', 'script not found')
    const scenario = await this.#d.loadScenario(script.scenario)
    if (scenario === undefined) throw new ScriptError('invalid_argument', 'the scenario of the script does not exist')
    await this.#d.faults.stopAll()
    this.#state = 'idle'
    this.#resetting = true
    try {
      this.#d.simulation.reset(scenario)
    }
    finally {
      this.#resetting = false
    }
    this.#script = script
    this.#steps = [...script.steps].sort((a, b) => a.at - b.at)
    this.#done = 0
    this.#elapsed = 0
    this.#log = []
    const last = this.#steps.at(-1)?.at ?? 0
    this.#end = script.endAtSec ?? last + 5
    this.#state = 'running'
    this.#d.simulation.start()
    this.#d.log.info('script started', { script: script.id })
    this.onTick(this.#d.simulation.world)
    return this.status()
  }

  /** Stops the script and the faults it started. */
  async stop(): Promise<void> {
    if (this.#state === 'running') this.#finish('stopped')
    await this.#chain
    await this.#d.faults.stopAll()
  }

  /** Runs the steps that are due. Public for tests: they pass a world with `timeSec`. */
  onTick(world: Pick<World, 'timeSec'>): void {
    if (this.#state !== 'running') return
    this.#elapsed = world.timeSec
    while (this.#done < this.#steps.length && (this.#steps[this.#done] as Step).at <= this.#elapsed) {
      const step = this.#steps[this.#done] as Step
      this.#done++
      this.#chain = this.#chain.then(() => this.#run(step))
    }
    if (this.#done >= this.#steps.length && this.#elapsed >= this.#end) this.#finish('finished')
  }

  /** Resolves when every due step finished. */
  idle(): Promise<void> {
    return this.#chain
  }

  #finish(state: 'finished' | 'stopped'): void {
    this.#state = state
    this.#d.log.info('script ended', { script: this.#script?.id ?? null, state })
  }

  async #run(step: Step): Promise<void> {
    const name = 'fault' in step ? step.fault : step.action
    try {
      if ('fault' in step) await this.#d.faults.start(step.fault, step.params)
      else await this.#action(step.action, step.params)
      this.#note(step.at, name, null)
    }
    catch (error) {
      this.#note(step.at, name, error instanceof Error ? error.message : 'error')
    }
  }

  async #action(action: keyof typeof actionParams, raw: Record<string, unknown>): Promise<void> {
    const world = this.#d.simulation.world
    switch (action) {
      case 'look': {
        const p = actionParams.look.parse(raw)
        world.setLook(p.name, p.visibilityM)
        return
      }
      case 'person_flag': {
        const p = actionParams.person_flag.parse(raw)
        world.setPersonFlag(p.actor, p.flag, p.value)
        return
      }
      case 'person_goto': {
        const p = actionParams.person_goto.parse(raw)
        world.sendPersonTo(p.actor, p.x, p.y)
        return
      }
      case 'person_enter_zone': {
        const p = actionParams.person_enter_zone.parse(raw)
        const zone = world.zones.find(z => z.id === p.zoneId)
        if (zone === undefined) throw new ScriptError('not_found', 'zone not found')
        const [x, y] = zoneCenter(zone)
        world.sendPersonTo(p.actor, x, y)
        return
      }
      case 'stop_fault': {
        const p = actionParams.stop_fault.parse(raw)
        await this.#d.faults.stop(p.fault, p.cameraId === undefined ? {} : { cameraId: p.cameraId })
        return
      }
      case 'stop_all_faults':
        await this.#d.faults.stopAll()
    }
  }

  #note(at: number, name: string, error: string | null): void {
    this.#log.push({ at, name, ok: error === null, error })
    if (this.#log.length > 200) this.#log.shift()
    if (error !== null) this.#d.log.warn('script step failed', { name })
  }
}

/** Mean of the vertices of the zone, or its center for a circle. Enough to send a person inside the zone. */
function zoneCenter(zone: World['zones'][number]): [number, number] {
  const polygon = zone.polygon
  const n = Math.max(1, polygon.length)
  return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n]
}
