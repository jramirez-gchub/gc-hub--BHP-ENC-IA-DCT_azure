/** Helpers of the specs of the detector, the ledger and the evidence. Imported only by `*.spec.ts` files. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EncoderProcess, ExitResult, Spawner } from '../evidence/spawner.ts'
import { loadConfig } from '../config.ts'
import type { SimConfig } from '../config.ts'
import type { Logger, SimContext } from '../runtime/context.ts'
import { CameraFeeds } from '../runtime/feeds.ts'
import { Simulation } from '../runtime/simulation.ts'
import type { Scenario } from '../scenario/schema.ts'

export interface LogRecord { level: string, message: string, fields?: Record<string, unknown> }

export function memoryLogger(): Logger & { records: LogRecord[] } {
  const records: LogRecord[] = []
  return {
    records,
    info: (message, fields) => { records.push({ level: 'info', message, fields }) },
    warn: (message, fields) => { records.push({ level: 'warn', message, fields }) },
    error: (message, fields) => { records.push({ level: 'error', message, fields }) },
  }
}

export interface Harness {
  ctx: SimContext
  config: SimConfig
  log: ReturnType<typeof memoryLogger>
  dir: string
  /** Steps the simulation `n` ticks. */
  step(n: number): void
  cleanup(): void
}

export function makeHarness(scenario: Scenario, overrides: Record<string, string> = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sim-detector-'))
  const config = loadConfig({
    SIM_CONTROL_TOKEN: 'test-token-test-token-test-token',
    SIM_RAW_TOKEN: 'test-raw-test-raw-test-raw-xx',
    SIM_DATA_DIR: dir,
    SIM_WIDTH: '640',
    SIM_HEIGHT: '360',
    ...overrides,
  })
  const simulation = new Simulation({ scenario, seed: 1, onError: error => { throw error } })
  const feeds = new CameraFeeds(simulation, { width: config.width, height: config.height, onError: error => { throw error } })
  const log = memoryLogger()
  const ctx: SimContext = { config, simulation, feeds, log }
  return {
    ctx,
    config,
    log,
    dir,
    step: n => { for (let i = 0; i < n; i++) simulation.stepOnce() },
    cleanup: () => {
      feeds.dispose()
      simulation.dispose()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

export interface FakeProcess {
  command: string
  args: readonly string[]
  written: Uint8Array[]
  ended: boolean
  killed: boolean
  /** Ends the process with this result. */
  exit(result: ExitResult): void
  /** Makes `write` return false until `drain()`. */
  stall: boolean
  drain(): void
}

export interface FakeSpawner {
  spawn: Spawner
  processes: FakeProcess[]
}

/**
 * Fake encoder. On `end()` it writes the temporary file (the last argument) and exits with code 0
 * unless `auto` is false. With `error`, every process fails to start with that error code.
 */
export function fakeSpawner(options: { auto?: boolean, errorCode?: string } = {}): FakeSpawner {
  const auto = options.auto ?? true
  const processes: FakeProcess[] = []
  const spawn: Spawner = (command, args) => {
    let exitCallback: ((result: ExitResult) => void) | null = null
    let drainCallback: (() => void) | null = null
    let exited = false
    const fake: FakeProcess = {
      command, args, written: [], ended: false, killed: false, stall: false,
      exit(result) {
        if (exited) return
        exited = true
        exitCallback?.(result)
      },
      drain() {
        fake.stall = false
        const cb = drainCallback
        drainCallback = null
        cb?.()
      },
    }
    processes.push(fake)
    const proc: EncoderProcess = {
      write(chunk) {
        fake.written.push(chunk)
        return !fake.stall
      },
      onDrain(cb) { drainCallback = cb },
      end() {
        fake.ended = true
        const out = args.at(-1)
        if (out && options.errorCode === undefined) writeFileSync(out, 'fake')
        if (auto) queueMicrotask(() => fake.exit({ code: 0 }))
      },
      onExit(cb) {
        exitCallback = cb
        if (options.errorCode !== undefined) {
          const error: NodeJS.ErrnoException = Object.assign(new Error('spawn failed'), { code: options.errorCode })
          queueMicrotask(() => fake.exit({ code: null, error }))
        }
      },
      kill() {
        fake.killed = true
        queueMicrotask(() => fake.exit({ code: null }))
      },
    }
    return proc
  }
  return { spawn, processes }
}

export const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

export function readNdjson(path: string): Record<string, unknown>[] {
  const text = readFileSync(path, 'utf8')
  return text.split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as Record<string, unknown>)
}
