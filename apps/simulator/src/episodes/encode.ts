/** ffmpeg encoders of the episodes: one JPEG frame, or an H.264 clip fed frame by frame. Same settings as the recorder. */
import { CLIP_ENCODER_THREADS } from '../evidence/recorder.ts'
import { spawnProcess } from '../evidence/spawner.ts'
import type { EncoderProcess, Spawner } from '../evidence/spawner.ts'
import { TICK_HZ } from '../world/types.ts'
import { EpisodeError } from './stage.ts'

const ENCODER_EXIT_TIMEOUT_MS = 60_000

const rawInput = (width: number, height: number): string[] => [
  '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`,
]

/** Arguments of the single-frame JPEG encoder (as the recorder: quality 3, yuvj420p). */
export function jpegArgs(width: number, height: number, outPath: string): string[] {
  return [...rawInput(width, height), '-framerate', '1', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', '-y', outPath]
}

/** Arguments of the clip encoder: H.264 Constrained Baseline, yuv420p, GOP of 1 s, 15 fps, +faststart. */
export function clipArgs(width: number, height: number, outPath: string): string[] {
  return [
    ...rawInput(width, height), '-framerate', String(TICK_HZ), '-i', 'pipe:0', '-an',
    '-c:v', 'libx264', '-profile:v', 'baseline', '-bf', '0', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
    ...CLIP_ENCODER_THREADS, '-g', String(TICK_HZ), '-r', String(TICK_HZ), '-movflags', '+faststart', '-f', 'mp4', '-y', outPath,
  ]
}

export interface Encoder {
  /** Writes one frame. The caller gives a copy: the stream keeps the reference. */
  write(frame: Uint8Array): Promise<void>
  /** Ends the input and waits for the exit. Rejects when ffmpeg fails. */
  finish(): Promise<void>
  kill(): void
}

export function startEncoder(spawn: Spawner | undefined, ffmpegPath: string, args: readonly string[]): Encoder {
  const proc: EncoderProcess = (spawn ?? spawnProcess)(ffmpegPath, args)
  const exited = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill()
      reject(new EpisodeError('ffmpeg did not finish in time'))
    }, ENCODER_EXIT_TIMEOUT_MS)
    proc.onExit(result => {
      clearTimeout(timer)
      if (result.error?.code === 'ENOENT') reject(new EpisodeError('ffmpeg not found'))
      else if (result.error || result.code !== 0) reject(new EpisodeError(`ffmpeg failed (code ${String(result.code)})`))
      else resolve()
    })
  })
  // It can reject before the caller awaits it (the encoder dies in the middle of the clip).
  exited.catch(() => undefined)
  return {
    // A process that dies never drains: the wait ends with its exit result (an error when it failed).
    write: chunk => (proc.write(chunk) ? Promise.resolve() : Promise.race([new Promise<void>(resolve => { proc.onDrain(resolve) }), exited])),
    finish: () => {
      proc.end()
      return exited
    },
    kill: () => { proc.kill() },
  }
}
