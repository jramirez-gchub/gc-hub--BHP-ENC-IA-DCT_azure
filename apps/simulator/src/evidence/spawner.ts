/** Process spawner for the encoders. Injectable so tests need no real ffmpeg. */
import { spawn } from 'node:child_process'

export interface ExitResult {
  code: number | null
  /** Set when the process could not start (for example ENOENT). */
  error?: NodeJS.ErrnoException
}

export interface EncoderProcess {
  /** Same contract as `Writable.write`: `false` means wait for `onDrain`. */
  write(chunk: Uint8Array): boolean
  onDrain(callback: () => void): void
  end(): void
  /** Called once, when the process ends or fails to start. */
  onExit(callback: (result: ExitResult) => void): void
  kill(): void
}

export type Spawner = (command: string, args: readonly string[]) => EncoderProcess

/** Real spawner. `spawn` with an argument array and no shell: no input is ever interpreted by a shell. */
export const spawnProcess: Spawner = (command, args) => {
  const child = spawn(command, [...args], { stdio: ['pipe', 'ignore', 'ignore'], shell: false })
  child.stdin.on('error', () => { /* EPIPE after the encoder exits: the exit result reports the failure */ })
  let done = false
  return {
    write: chunk => child.stdin.write(chunk),
    onDrain: callback => { child.stdin.once('drain', callback) },
    end: () => { child.stdin.end() },
    onExit: callback => {
      const finish = (result: ExitResult): void => {
        if (done) return
        done = true
        callback(result)
      }
      child.once('error', error => finish({ code: null, error }))
      child.once('close', code => finish({ code }))
    },
    kill: () => { child.kill('SIGKILL') },
  }
}
