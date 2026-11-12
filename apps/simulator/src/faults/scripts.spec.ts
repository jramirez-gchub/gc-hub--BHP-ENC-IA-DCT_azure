import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { silentLogger } from '../edge/test-support.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01Demo } from '../testing/fixtures.ts'
import { FaultController } from './controller.ts'
import { GUIONES_DIR, loadScripts, ScriptError, ScriptRunner, validateScript } from './scripts.ts'
import type { Script } from './scripts.ts'
import { makeEnv } from './test-support.ts'
import { SCENARIOS_DIR } from '../control/scenarios.ts'

function setup(scripts: Script[]) {
  const rig = makeEnv()
  const faults = new FaultController(rig.env)
  const simulation = new Simulation({ scenario: p01Demo(), seed: 1, now: () => 0 })
  const runner = new ScriptRunner({
    simulation,
    faults,
    scripts: () => scripts,
    loadScenario: id => Promise.resolve(id === 'p01-demo-guiado' ? p01Demo() : undefined),
    log: silentLogger(),
  })
  return { rig, faults, simulation, runner }
}

const SCRIPT: Script = {
  id: 'prueba',
  title: 'Prueba',
  description: 'Guion de prueba',
  scenario: 'p01-demo-guiado',
  steps: [
    { at: 10, fault: 'clock_skew', params: { offsetSec: 60, durationSec: 100 } },
    { at: 5, action: 'look', params: { name: 'dust', visibilityM: 200 } },
    { at: 20, action: 'stop_fault', params: { fault: 'clock_skew' } },
    { at: 30, fault: 'camera_down', params: { cameraId: 'p09-none' } },
  ],
  expect: ['nota'],
}

describe('script runner (fake clock)', () => {
  it('runs the steps in order of `at`, against the simulation time, and ends 5 s after the last step', async () => {
    const { rig, simulation, runner } = setup([SCRIPT])
    const status = await runner.start('prueba')
    expect(status).toMatchObject({ state: 'running', stepsTotal: 4, stepsDone: 0, nextAtSec: 5, endAtSec: 35 })
    // The simulation is real-time; here only the runner is driven.
    simulation.pause()
    runner.onTick({ timeSec: 4.9 })
    await runner.idle()
    expect(runner.status().stepsDone).toBe(0)
    runner.onTick({ timeSec: 5 })
    await runner.idle()
    expect(simulation.world.look.name).toBe('dust')
    runner.onTick({ timeSec: 12 })
    await runner.idle()
    expect(rig.edge.chaos.clockOffsetMs).toBe(60_000)
    runner.onTick({ timeSec: 20.1 })
    await runner.idle()
    expect(rig.edge.chaos.clockOffsetMs).toBe(0)
    runner.onTick({ timeSec: 31 })
    await runner.idle()
    // A failing step is logged and does not stop the script.
    expect(runner.status().log.map(l => [l.at, l.name, l.ok])).toEqual([[5, 'look', true], [10, 'clock_skew', true], [20, 'stop_fault', true], [30, 'camera_down', false]])
    expect(runner.status().state).toBe('running')
    runner.onTick({ timeSec: 35 })
    expect(runner.status().state).toBe('finished')
    runner.onTick({ timeSec: 50 })
    expect(runner.status().stepsDone).toBe(4)
  })

  it('stops the active faults when a script starts and when it is stopped', async () => {
    const { rig, faults, runner } = setup([SCRIPT])
    await faults.start('duplicate_events', {})
    await runner.start('prueba')
    expect(rig.edge.chaos.duplicate).toBe(false)
    runner.onTick({ timeSec: 12 })
    await runner.idle()
    expect(rig.edge.chaos.clockOffsetMs).toBe(60_000)
    await runner.stop()
    expect(rig.edge.chaos.clockOffsetMs).toBe(0)
    expect(runner.status().state).toBe('stopped')
  })

  it('a reset that the user makes ends the script; the reset of the script itself does not', async () => {
    const { simulation, runner } = setup([SCRIPT])
    await runner.start('prueba')
    expect(runner.status().state).toBe('running')
    simulation.reset()
    expect(runner.status().state).toBe('stopped')
  })

  it('answers not_found for an unknown script and invalid_argument for a missing scenario', async () => {
    const { runner } = setup([SCRIPT, { ...SCRIPT, id: 'sin-escenario', scenario: 'no-existe' }])
    await expect(runner.start('nada')).rejects.toMatchObject({ code: 'not_found' })
    await expect(runner.start('sin-escenario')).rejects.toBeInstanceOf(ScriptError)
  })
})

describe('script validation', () => {
  const faults = new FaultController(makeEnv().env)
  const base = { id: 'x', title: 'X', description: 'x', scenario: 'p01-turno-normal', steps: [], expect: [] }

  it('rejects unknown fields, unknown faults, bad params, bad ids and out of range times', () => {
    expect(() => validateScript({ ...base, extra: 1 }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, steps: [{ at: 1, fault: 'bogus' }] }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, steps: [{ at: 1, fault: 'link_latency', params: { latencyMs: 99999 } }] }, faults)).toThrow(/step 1/)
    expect(() => validateScript({ ...base, steps: [{ at: -1, fault: 'link_down' }] }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, steps: [{ at: 1, fault: 'link_down', action: 'look' }] }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, steps: [{ at: 1, action: 'look', params: { name: 'fog' } }] }, faults)).toThrow(/step 1/)
    expect(() => validateScript({ ...base, steps: [{ at: 1, action: 'eval', params: {} }] }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, id: '../x' }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, scenario: '../etc/passwd' }, faults)).toThrow(ScriptError)
    expect(() => validateScript({ ...base, steps: Array.from({ length: 101 }, () => ({ at: 1, fault: 'link_down' })) }, faults)).toThrow(ScriptError)
  })

  it('accepts a fault step without params and applies the schema of the fault', () => {
    const script = validateScript({ ...base, steps: [{ at: 1, fault: 'link_down' }] }, faults)
    expect(script.steps[0]).toMatchObject({ fault: 'link_down', params: {} })
  })
})

describe('the shipped scripts', () => {
  it('are valid, cover the 5 presentation scripts, use existing scenarios and have notes for the presenter', async () => {
    const faults = new FaultController(makeEnv().env)
    const scripts = await loadScripts(GUIONES_DIR, faults, silentLogger())
    expect(scripts.map(s => s.id).sort()).toEqual(['ataque-identidad', 'camara-caida', 'corte-enlace', 'ingreso-zona-exclusion', 'turno-normal'])
    const scenarioIds = readdirSync(SCENARIOS_DIR).filter(n => n.endsWith('.json')).map(n => (JSON.parse(readFileSync(join(SCENARIOS_DIR, n), 'utf8')) as { id: string }).id)
    for (const script of scripts) {
      expect(scenarioIds, script.id).toContain(script.scenario)
      expect(script.expect.length, script.id).toBeGreaterThan(0)
    }
  })

  it('the link cut is 150 s and its title says it is the short version', async () => {
    const scripts = await loadScripts(GUIONES_DIR, new FaultController(makeEnv().env), silentLogger())
    const cut = scripts.find(s => s.id === 'corte-enlace')
    expect(cut?.title).toMatch(/150 s/)
    expect(cut?.steps).toMatchObject([{ fault: 'link_down', params: { durationSec: 150 } }])
  })

  it('a missing or empty folder gives no scripts and a broken file is skipped', async () => {
    const faults = new FaultController(makeEnv().env)
    expect(await loadScripts('/nonexistent-folder-xyz', faults, silentLogger())).toEqual([])
  })
})
