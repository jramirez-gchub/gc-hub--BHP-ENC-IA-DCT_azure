/**
 * Development commands.
 *   frame: renders one camera at a world time and writes a PNG (default: the OS temp dir).
 *   bench: measures world step + render + annotate per frame.
 * Relative paths are resolved from the directory where the command was typed (INIT_CWD under pnpm),
 * then from this package directory.
 */
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadScenarioFile } from './scenario/load.ts'
import { LOOK_NAMES } from './scenario/schema.ts'
import type { LookName } from './scenario/schema.ts'
import { World } from './world/world.ts'
import { annotate } from './render/annotate.ts'
import { encodePng } from './render/png.ts'
import { renderCamera } from './render/raster.ts'
import { createRenderTarget } from './render/target.ts'

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SCENARIO = 'scenarios/p01-turno-normal.json'
const callerDir = process.env.INIT_CWD ?? process.cwd()

function resolveInput(p: string): string {
  if (isAbsolute(p)) return p
  const fromCaller = resolve(callerDir, p)
  return existsSync(fromCaller) ? fromCaller : resolve(PACKAGE_DIR, p)
}

function num(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`)
  return n
}

function optNum(name: string, value: string | undefined): number | undefined {
  return value === undefined ? undefined : num(name, value, 0)
}

const OPTIONS = {
  scenario: { type: 'string' },
  camera: { type: 'string' },
  t: { type: 'string' },
  seed: { type: 'string' },
  width: { type: 'string' },
  height: { type: 'string' },
  look: { type: 'string' },
  visibility: { type: 'string' },
  pan: { type: 'string' },
  tilt: { type: 'string' },
  hfov: { type: 'string' },
  out: { type: 'string' },
  frames: { type: 'string' },
  'no-osd': { type: 'boolean' },
} as const

async function main(): Promise<void> {
  // pnpm forwards a literal `--` to the script; drop it.
  const argv = process.argv.slice(2).filter(a => a !== '--')
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true })
  const command = positionals[0] ?? 'frame'
  const scenario = await loadScenarioFile(resolveInput(values.scenario ?? DEFAULT_SCENARIO))
  const seed = num('seed', values.seed, 1)
  const width = num('width', values.width, 1280)
  const height = num('height', values.height, 720)
  const world = new World(scenario, seed)

  if (values.look !== undefined) {
    if (!(LOOK_NAMES as readonly string[]).includes(values.look)) throw new Error(`--look must be one of ${LOOK_NAMES.join(', ')}`)
    world.setLook(values.look as LookName, optNum('visibility', values.visibility))
  }

  if (command === 'frame') {
    const cameraId = values.camera ?? scenario.cameras[0]?.id ?? ''
    world.advanceTo(num('t', values.t, 0))
    const pan = optNum('pan', values.pan), tilt = optNum('tilt', values.tilt), hfov = optNum('hfov', values.hfov)
    if (pan !== undefined || tilt !== undefined || hfov !== undefined) world.updateCamera(cameraId, { pan, tilt, hfov })
    const target = createRenderTarget(width, height)
    renderCamera(world, cameraId, target, { osd: !values['no-osd'] })
    const boxes = annotate(target)
    const out = values.out ? resolve(callerDir, values.out) : resolve(tmpdir(), `sim-${scenario.id}-${cameraId}-t${world.tick}.png`)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, encodePng(target))
    console.log(JSON.stringify({ out, camera: cameraId, tick: world.tick, timeSec: world.timeSec, simTime: world.simTime, look: world.look, annotations: boxes }))
    return
  }

  if (command === 'bench') {
    const frames = Math.max(1, Math.floor(num('frames', values.frames, 150)))
    const target = createRenderTarget(width, height)
    const cameraIds = values.camera ? [values.camera] : world.cameras.map(c => c.id)
    // Warm-up: builds the static scene and lets the JIT compile the hot paths.
    for (let i = 0; i < 30; i++) { world.step(); renderCamera(world, cameraIds[0] ?? '', target); annotate(target) }
    console.log(`node ${process.version}, ${width}x${height}, ${frames} frames per camera, look ${world.look.name}`)
    for (const id of cameraIds) {
      let tStep = 0, tRender = 0, tAnnotate = 0
      for (let i = 0; i < frames; i++) {
        const a = performance.now()
        world.step()
        const b = performance.now()
        renderCamera(world, id, target)
        const c = performance.now()
        annotate(target)
        const d = performance.now()
        tStep += b - a; tRender += c - b; tAnnotate += d - c
      }
      const f = (x: number): string => (x / frames).toFixed(2)
      console.log(`${id}: step=${f(tStep)}ms render=${f(tRender)}ms annotate=${f(tAnnotate)}ms total=${f(tStep + tRender + tAnnotate)}ms/frame`)
    }
    return
  }

  throw new Error(`unknown command "${command}" (use frame or bench)`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
