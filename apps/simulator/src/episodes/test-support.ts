/** Helpers of the episode tests. Only `*.spec.ts` files import this module. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EncoderProcess, ExitResult, Spawner } from '../evidence/spawner.ts'
import { loadFaena } from '../faena/load.ts'
import type { Faena } from '../faena/load.ts'
import { generateHistory } from '../history/generate.ts'
import type { FindingRecipe } from '../history/types.ts'
import type { Logger } from '../runtime/context.ts'

/** Fixed "now" of the test history (the same as the frozen seed). */
export const TEST_NOW = new Date('2026-11-10T15:00:00-03:00')

export interface Fixture {
  faena: Faena
  recipes: readonly FindingRecipe[]
}

let cached: Promise<Fixture> | null = null

/** The faena and the recipes of one month of history, built once per test file. */
export function fixture(): Promise<Fixture> {
  cached ??= loadFaena().then(faena => ({ faena, recipes: generateHistory({ faena, now: TEST_NOW }).recipes }))
  return cached
}

export function tempDir(): { dir: string, cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'episodes-'))
  return { dir, cleanup: () => { rmSync(dir, { recursive: true, force: true }) } }
}

export const silentLog: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined }

export interface FakeEncoder {
  args: string[]
  frames: Uint8Array[]
}

/** Fake ffmpeg: it counts the frames and, at the end of the input, writes a small file at the last argument. */
export function fakeSpawner(options: { fail?: boolean } = {}): { spawn: Spawner, runs: FakeEncoder[] } {
  const runs: FakeEncoder[] = []
  const spawn: Spawner = (_command, args) => {
    const run: FakeEncoder = { args: [...args], frames: [] }
    runs.push(run)
    let exit: ((result: ExitResult) => void) | null = null
    const proc: EncoderProcess = {
      write(chunk) {
        run.frames.push(chunk)
        return true
      },
      onDrain() { /* never stalls */ },
      end() {
        const out = args.at(-1)
        if (out !== undefined && options.fail !== true) writeFileSync(out, `fake-${runs.length}-${run.frames.length}`)
        queueMicrotask(() => exit?.({ code: options.fail === true ? 1 : 0 }))
      },
      onExit(callback) { exit = callback },
      kill() { /* nothing to stop */ },
    }
    return proc
  }
  return { spawn, runs }
}
