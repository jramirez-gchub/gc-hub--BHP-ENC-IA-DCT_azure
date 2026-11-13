/**
 * Development commands.
 *   frame: renders one camera (or a free pose with --x, --y, --z) at a world time and writes a PNG (default: the OS
 *          temp dir).
 *   bench: measures world step + render + annotate per frame (mean and 95th percentile).
 *   bench-all: the bench for every scenario file and every look; median and 95th percentile per camera.
 *   realtime: runs the simulation in real time with 4 camera feeds for --seconds and counts the dropped ticks.
 *             With --ffmpeg it also encodes every feed with x264 to a null output and reports the CPU of ffmpeg.
 *   media-pack: renders the example media pack of the web app (clip, thumbnail and sidecar per scene) from the
 *          scenes of media-pack/ into --out. Options: --only <base>[,<base>], --force, --scenes <dir>.
 *   faces: face counts of every vehicle kind, prop kind and a person.
 *   history: writes one month of history of the site (faena/faena.json) as a development seed bundle into --out.
 *          Options: --now <ISO> (default: the current time), --days 30, --seed 1, --faena <file> and
 *          --recipes <file> (private evidence recipes; must be outside --out).
 *   episode: renders the evidence of historical findings (Fase 10.3): --recipes <file> --finding <id> [--kind thumbnail|clip],
 *          or --sample <n> --seed <s> [--now <ISO>] for a visual review. Writes into --out.
 * Relative paths are resolved from the directory where the command was typed (INIT_CWD under pnpm),
 * then from this package directory.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadScenarioFile } from './scenario/load.ts'
import { LOOK_NAMES } from './scenario/schema.ts'
import type { LookName } from './scenario/schema.ts'
import { World } from './world/world.ts'
import { generateScene, loadScenes, writePackReadme } from './media-pack/index.ts'
import { annotate } from './render/annotate.ts'
import { encodePng } from './render/png.ts'
import { renderCamera, renderPose, sceneFaceCounts } from './render/raster.ts'
import { createRenderTarget } from './render/target.ts'
import { CameraFeeds } from './runtime/feeds.ts'
import { Simulation } from './runtime/simulation.ts'
import { minimalFaceCounts } from './render/inventory.ts'
import type { Scenario } from './scenario/schema.ts'
import { loadFaena } from './faena/load.ts'
import { DEFAULT_HISTORY_DAYS, generateHistory, isInside, writeRecipes, writeSeedBundle } from './history/index.ts'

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
  x: { type: 'string' },
  y: { type: 'string' },
  z: { type: 'string' },
  seconds: { type: 'string' },
  ffmpeg: { type: 'boolean' },
  force: { type: 'boolean' },
  only: { type: 'string' },
  scenes: { type: 'string' },
  'no-osd': { type: 'boolean' },
  now: { type: 'string' },
  days: { type: 'string' },
  recipes: { type: 'string' },
  faena: { type: 'string' },
  finding: { type: 'string' },
  kind: { type: 'string' },
  sample: { type: 'string' },
} as const

interface Stats { mean: number, p50: number, p95: number }

function stats(values: number[]): Stats {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  return { mean: values.reduce((a, b) => a + b, 0) / Math.max(1, values.length), p50: at(0.5), p95: at(0.95) }
}

/** Per camera: world step + render + annotate times of `frames` frames after a warm-up, in ms. */
function benchWorld(scenario: Scenario, seed: number, look: LookName | undefined, width: number, height: number, frames: number, cameraIds: readonly string[]): Map<string, { step: Stats, render: Stats, annotate: Stats, total: Stats }> {
  const out = new Map<string, { step: Stats, render: Stats, annotate: Stats, total: Stats }>()
  const target = createRenderTarget(width, height)
  for (const id of cameraIds) {
    // A fresh world per camera: every camera sees the same part of the scenario.
    const world = new World(scenario, seed)
    if (look) world.setLook(look)
    for (let i = 0; i < 30; i++) { world.step(); renderCamera(world, id, target); annotate(target) }
    const s: number[] = [], r: number[] = [], a: number[] = [], t: number[] = []
    for (let i = 0; i < frames; i++) {
      const t0 = performance.now()
      world.step()
      const t1 = performance.now()
      renderCamera(world, id, target)
      const t2 = performance.now()
      annotate(target)
      const t3 = performance.now()
      s.push(t1 - t0); r.push(t2 - t1); a.push(t3 - t2); t.push(t3 - t0)
    }
    out.set(id, { step: stats(s), render: stats(r), annotate: stats(a), total: stats(t) })
  }
  return out
}

async function main(): Promise<void> {
  // pnpm forwards a literal `--` to the script; drop it.
  const argv = process.argv.slice(2).filter(a => a !== '--')
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true })
  const command = positionals[0] ?? 'frame'
  const seed = num('seed', values.seed, 1)
  const width = num('width', values.width, 1280)
  const height = num('height', values.height, 720)
  if (values.look !== undefined && !(LOOK_NAMES as readonly string[]).includes(values.look)) throw new Error(`--look must be one of ${LOOK_NAMES.join(', ')}`)
  const look = values.look as LookName | undefined

  if (command === 'bench-all') {
    const dir = resolve(PACKAGE_DIR, 'scenarios')
    const frames = Math.max(1, Math.floor(num('frames', values.frames, 120)))
    const looks = look ? [look] : LOOK_NAMES
    console.log(`node ${process.version}, ${width}x${height}, ${frames} frames per camera; total = step + render + annotate (ms)`)
    console.log('scenario | look | camera | median | p95 | render median | annotate median')
    for (const name of readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
      const sc = await loadScenarioFile(resolve(dir, name))
      for (const l of looks) {
        const result = benchWorld(sc, seed, l, width, height, frames, sc.cameras.map(c => c.id))
        for (const [id, r] of result) {
          console.log(`${sc.id} | ${l} | ${id} | ${r.total.p50.toFixed(2)} | ${r.total.p95.toFixed(2)} | ${r.render.p50.toFixed(2)} | ${r.annotate.p50.toFixed(2)}`)
        }
      }
    }
    return
  }

  if (command === 'history') {
    if (!values.out) throw new Error('history needs --out <dir>')
    // The only place that reads the host clock: generators take "now" as a parameter.
    const now = values.now === undefined ? new Date() : new Date(values.now)
    if (!Number.isFinite(now.getTime())) throw new Error('--now must be an ISO 8601 date')
    await history(resolve(callerDir, values.out), now, num('days', values.days, DEFAULT_HISTORY_DAYS), seed, values.recipes, values.faena)
    return
  }

  if (command === 'episode') {
    if (!values.out) throw new Error('episode needs --out <dir>')
    if (values.kind !== undefined && values.kind !== 'thumbnail' && values.kind !== 'clip') throw new Error('--kind must be thumbnail or clip')
    const { runEpisodeCommand } = await import('./episodes/command.ts')
    await runEpisodeCommand({
      out: resolve(callerDir, values.out), kind: values.kind ?? 'thumbnail', seed, ffmpegPath: process.env.SIM_FFMPEG_PATH ?? 'ffmpeg',
      ...(values.recipes === undefined ? {} : { recipes: resolveInput(values.recipes) }),
      ...(values.finding === undefined ? {} : { finding: values.finding }),
      ...(values.sample === undefined ? {} : { sample: Math.max(1, Math.floor(num('sample', values.sample, 1))) }),
      ...(values.now === undefined ? {} : { now: values.now }),
      ...(values.faena === undefined ? {} : { faenaPath: resolveInput(values.faena) }),
    })
    return
  }

  if (command === 'media-pack') {
    if (!values.out) throw new Error('media-pack needs --out <dir>')
    await mediaPack(resolve(callerDir, values.out), resolveInput(values.scenes ?? 'media-pack'), values.only, values.force === true)
    return
  }

  const scenario = await loadScenarioFile(resolveInput(values.scenario ?? DEFAULT_SCENARIO))
  const world = new World(scenario, seed)
  if (look) world.setLook(look, optNum('visibility', values.visibility))

  if (command === 'faces') {
    world.advanceTo(num('t', values.t, 0))
    console.log(JSON.stringify({ scenario: scenario.id, scene: sceneFaceCounts(world), models: minimalFaceCounts() }, null, 2))
    return
  }

  if (command === 'realtime') {
    await realtime(scenario, seed, look, width, height, num('seconds', values.seconds, 60), values.ffmpeg === true)
    return
  }

  if (command === 'frame') {
    const cameraId = values.camera ?? scenario.cameras[0]?.id ?? ''
    world.advanceTo(num('t', values.t, 0))
    const pan = optNum('pan', values.pan), tilt = optNum('tilt', values.tilt), hfov = optNum('hfov', values.hfov)
    const x = optNum('x', values.x), y = optNum('y', values.y), z = optNum('z', values.z)
    const target = createRenderTarget(width, height)
    if (x !== undefined || y !== undefined || z !== undefined) {
      // Free pose (like the free view of the console): the camera options give the direction.
      const base = world.getCamera(cameraId)
      const pose = { x: x ?? base?.x ?? 0, y: y ?? base?.y ?? 0, height: z ?? 30, pan: pan ?? 0, tilt: tilt ?? 25, hfov: hfov ?? 70 }
      renderPose(world, pose, 'VISTA LIBRE', target, { osd: !values['no-osd'] })
    } else {
      if (pan !== undefined || tilt !== undefined || hfov !== undefined) world.updateCamera(cameraId, { pan, tilt, hfov })
      renderCamera(world, cameraId, target, { osd: !values['no-osd'] })
    }
    const boxes = annotate(target)
    const out = values.out ? resolve(callerDir, values.out) : resolve(tmpdir(), `sim-${scenario.id}-${cameraId}-t${world.tick}.png`)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, encodePng(target))
    console.log(JSON.stringify({ out, camera: cameraId, tick: world.tick, timeSec: world.timeSec, simTime: world.simTime, look: world.look, annotations: boxes }))
    return
  }

  if (command === 'bench') {
    const frames = Math.max(1, Math.floor(num('frames', values.frames, 150)))
    const cameraIds = values.camera ? [values.camera] : world.cameras.map(c => c.id)
    console.log(`node ${process.version}, ${width}x${height}, ${frames} frames per camera, look ${world.look.name}`)
    const result = benchWorld(scenario, seed, look, width, height, frames, cameraIds)
    for (const [id, r] of result) {
      const f = (x: number): string => x.toFixed(2)
      console.log(`${id}: step=${f(r.step.mean)}ms render=${f(r.render.mean)}ms annotate=${f(r.annotate.mean)}ms total=${f(r.total.mean)}ms/frame (p95 ${f(r.total.p95)}ms)`)
    }
    return
  }

  throw new Error(`unknown command "${command}" (use frame, bench, bench-all, realtime, media-pack, faces, history or episode)`)
}

/** Writes the seed bundle (and the private recipes) and prints one summary line per file. */
async function history(out: string, now: Date, days: number, seed: number, recipes: string | undefined, faenaPath: string | undefined): Promise<void> {
  const recipesPath = recipes === undefined ? undefined : resolve(callerDir, recipes)
  if (recipesPath !== undefined && isInside(recipesPath, out)) throw new Error('--recipes must be outside --out: the recipes never go to the cloud')
  const t0 = performance.now()
  const faena = await loadFaena(faenaPath === undefined ? undefined : resolveInput(faenaPath))
  const result = generateHistory({ faena, now, days, seed })
  const { manifest, bytes } = await writeSeedBundle(out, result)
  const recipeBytes = recipesPath === undefined ? null : await writeRecipes(recipesPath, result, out)
  const ms = performance.now() - t0
  console.log(JSON.stringify({ out, now: manifest.now, windowDays: manifest.windowDays, seed: manifest.seed, ms: Math.round(ms), counts: manifest.counts, bytes, recipes: recipesPath === undefined ? null : { path: recipesPath, bytes: recipeBytes } }))
}

/** Generates the example media pack. One line per scene: duration, file sizes and number of events. */
async function mediaPack(out: string, scenesDir: string, only: string | undefined, force: boolean): Promise<void> {
  const all = await loadScenes(scenesDir)
  const wanted = only ? only.split(',').map(s => s.trim()).filter(Boolean) : null
  const scenes = wanted ? all.filter(s => wanted.some(w => s.base === w || s.base.startsWith(`${w}_`))) : all
  if (scenes.length === 0) throw new Error('no scene matches --only')
  const t0 = performance.now()
  writePackReadme(out)
  let total = 0
  const mb = (n: number): string => (n / 1e6).toFixed(2)
  for (const scene of scenes) {
    const s0 = performance.now()
    const r = await generateScene(scene, { outDir: out, ffmpegPath: 'ffmpeg', force })
    total += r.bytes.video + r.bytes.thumbnail + r.bytes.sidecar
    const state = r.skipped ? 'skipped (exists)' : `${((performance.now() - s0) / 1000).toFixed(1)} s, ${r.events} events`
    console.log(`${r.base}: ${r.seconds} s, ${r.frames} frames, mp4 ${mb(r.bytes.video)} MB, jpg ${Math.round(r.bytes.thumbnail / 1000)} kB, json ${Math.round(r.bytes.sidecar / 1000)} kB, ${state}`)
  }
  console.log(`${scenes.length} scenes, ${mb(total)} MB, ${((performance.now() - t0) / 1000).toFixed(1)} s, ${out}`)
}

/**
 * Real-time run: the simulation at 15 ticks per second with every camera rendered on every tick (like 4 video
 * publishers). Reports the ticks that ran against the ticks that were due, the time of the tick work and the CPU.
 */
async function realtime(scenario: Scenario, seed: number, look: LookName | undefined, width: number, height: number, seconds: number, ffmpeg: boolean): Promise<void> {
  const simulation = new Simulation({ scenario, seed, onError: error => { throw error } })
  if (look) simulation.world.setLook(look)
  // Tick work: from the first tick listener (registered before the feeds) to the last one (after them).
  let tickStart = 0
  const work: number[] = []
  simulation.onTick(() => { tickStart = performance.now() })
  const feeds = new CameraFeeds(simulation, { width, height, onError: error => { throw error } })
  const encoders = new Map<string, ReturnType<typeof spawn>>()
  for (const camera of simulation.world.cameras) {
    let enc: ReturnType<typeof spawn> | null = null
    if (ffmpeg) {
      enc = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', '15', '-i', '-',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-g', '15', '-b:v', '2M', '-f', 'null', '-'], { stdio: ['pipe', 'ignore', 'inherit'] })
      encoders.set(camera.id, enc)
    }
    feeds.subscribe(camera.id, frame => { enc?.stdin?.write(Buffer.from(frame.rgba)) })
  }
  let lastTick = 0
  simulation.onTick(() => {
    lastTick = performance.now()
    work.push(lastTick - tickStart)
  })
  // Warm-up outside the measure: the static scene is built on the first frame of a world.
  const warm = createRenderTarget(width, height)
  for (const camera of simulation.world.cameras) renderCamera(simulation.world, camera.id, warm)
  const cpu0 = process.cpuUsage()
  const t0 = performance.now()
  simulation.start()
  await new Promise(resolve => setTimeout(resolve, seconds * 1000))
  simulation.pause()
  const elapsed = (performance.now() - t0) / 1000
  const cpu = process.cpuUsage(cpu0)
  // Ticks due when the last tick ran (the first one is due one period after the start). A tick that runs late
  // but runs is not dropped; the simulation drops ticks only after a long stall (more than 3 periods).
  const due = Math.floor((lastTick - t0) / (1000 / 15))
  const w = stats(work)
  console.log(JSON.stringify({
    scenario: scenario.id, look: simulation.world.look.name, size: `${width}x${height}`, cameras: simulation.world.cameras.length,
    seconds: Number(elapsed.toFixed(2)), ticksDue: due, ticksRan: work.length, ticksDropped: Math.max(0, due - work.length),
    tickWorkMs: { mean: Number(w.mean.toFixed(2)), p95: Number(w.p95.toFixed(2)), max: Number(Math.max(0, ...work).toFixed(2)) },
    nodeCpuCores: Number(((cpu.user + cpu.system) / 1e6 / elapsed).toFixed(3)),
  }))
  feeds.dispose()
  simulation.dispose()
  for (const [id, enc] of encoders) {
    const pid = enc.pid
    let cores = Number.NaN
    if (pid !== undefined && existsSync(`/proc/${pid}/stat`)) {
      // utime + stime in clock ticks (usually 100 per second).
      const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? []
      cores = (Number(fields[11]) + Number(fields[12])) / 100 / elapsed
    }
    enc.stdin?.end()
    console.log(JSON.stringify({ ffmpeg: id, cpuCores: Number(cores.toFixed(3)) }))
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
