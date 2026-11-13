/**
 * Renders the scenes of the example media pack: for each scene a clip "<base>.mp4", the thumbnail
 * "<base>_miniatura.jpg" (the middle frame, as the web app expects) and the annotation sidecar "<base>.json".
 * The world steps in fixed ticks and every frame comes from the software renderer. ffmpeg only encodes.
 */
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { annotate } from '../render/annotate.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import { spawnProcess } from '../evidence/spawner.ts'
import type { EncoderProcess, Spawner } from '../evidence/spawner.ts'
import { TICK_HZ } from '../world/types.ts'
import { World } from '../world/world.ts'
import type { Scene } from './scene.ts'
import { SidecarBuilder } from './sidecar.ts'

export const PACK_FPS = TICK_HZ
export const PACK_WIDTH = 1280
export const PACK_HEIGHT = 720
/** Rate control: constant quality with a ceiling, so a busy scene cannot make a huge file. */
const CRF = '27'
const MAX_RATE = '2500k'
const ENCODER_EXIT_TIMEOUT_MS = 120_000

export interface PackFiles {
  video: string
  thumbnail: string
  sidecar: string
}

export const packFiles = (dir: string, base: string): PackFiles => ({
  video: join(dir, `${base}.mp4`),
  thumbnail: join(dir, `${base}_miniatura.jpg`),
  sidecar: join(dir, `${base}.json`),
})

export const packComplete = (dir: string, base: string): boolean => Object.values(packFiles(dir, base)).every(p => existsSync(p))

/** Index of the frame that the app uses as the thumbnail: `frames_data[floor(length / 2)]`. */
export const middleFrame = (frameCount: number): number => Math.floor(frameCount / 2)

export interface GenerateOptions {
  outDir: string
  ffmpegPath: string
  spawn?: Spawner
  width?: number
  height?: number
  /** Replace the files of a scene that is already complete. */
  force?: boolean
}

export interface SceneResult {
  base: string
  skipped: boolean
  seconds: number
  frames: number
  bytes: { video: number, thumbnail: number, sidecar: number }
  events: number
}

export class EncoderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncoderError'
  }
}

const rawInput = (width: number, height: number): string[] => ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`]

/** Starts an encoder and returns what the caller needs to feed it and wait for its exit. */
function startEncoder(spawn: Spawner, ffmpegPath: string, args: readonly string[]) {
  const proc: EncoderProcess = spawn(ffmpegPath, args)
  const exited = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { proc.kill(); reject(new EncoderError('ffmpeg did not finish in time')) }, ENCODER_EXIT_TIMEOUT_MS)
    proc.onExit(result => {
      clearTimeout(timer)
      if (result.error?.code === 'ENOENT') reject(new EncoderError(`ffmpeg not found: ${ffmpegPath}`))
      else if (result.error || result.code !== 0) reject(new EncoderError(`ffmpeg failed (code ${String(result.code)})`))
      else resolve()
    })
  })
  // The promise may reject before the caller awaits it (the encoder dies in the middle of the clip).
  exited.catch(() => undefined)
  /** Writes one frame and waits when the encoder asks. The caller gives a copy: the stream keeps the reference. */
  const write = (chunk: Uint8Array): Promise<void> => proc.write(chunk) ? Promise.resolve() : new Promise<void>(resolve => { proc.onDrain(resolve) })
  return { write, end: () => { proc.end() }, kill: () => { proc.kill() }, exited }
}

function sizeOf(path: string): number {
  return statSync(path).size
}

/** Renders one scene into `outDir`. The files appear only when complete (written as `.tmp`, then renamed). */
export async function generateScene(scene: Scene, options: GenerateOptions): Promise<SceneResult> {
  const { outDir, ffmpegPath, force = false } = options
  const width = options.width ?? PACK_WIDTH
  const height = options.height ?? PACK_HEIGHT
  const spawn = options.spawn ?? spawnProcess
  const files = packFiles(outDir, scene.base)
  const frameCount = Math.round(scene.seconds * PACK_FPS)
  if (!force && packComplete(outDir, scene.base)) {
    return { base: scene.base, skipped: true, seconds: scene.seconds, frames: frameCount, bytes: { video: sizeOf(files.video), thumbnail: sizeOf(files.thumbnail), sidecar: sizeOf(files.sidecar) }, events: 0 }
  }
  mkdirSync(outDir, { recursive: true })
  const tmp = { video: `${files.video}.tmp`, thumbnail: `${files.thumbnail}.tmp`, sidecar: `${files.sidecar}.tmp` }

  const world = new World(scene.scenario, scene.seed)
  world.advanceTo(scene.startSec)
  const target = createRenderTarget(width, height)
  const sidecar = new SidecarBuilder(PACK_FPS, width, height)
  const middle = middleFrame(frameCount)
  let middleRgba: Uint8Array | null = null

  const video = startEncoder(spawn, ffmpegPath, [
    ...rawInput(width, height), '-framerate', String(PACK_FPS), '-i', 'pipe:0', '-an',
    // H.264 High, yuv420p, a keyframe every second (GOP of 15) so that a <video> element can seek. +faststart.
    '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'medium', '-crf', CRF, '-maxrate', MAX_RATE, '-bufsize', '5M',
    '-pix_fmt', 'yuv420p', '-g', String(PACK_FPS), '-keyint_min', String(PACK_FPS), '-sc_threshold', '0',
    '-r', String(PACK_FPS), '-movflags', '+faststart', '-f', 'mp4', '-y', tmp.video,
  ])
  try {
    for (let i = 0; i < frameCount; i++) {
      renderCamera(world, scene.camera, target)
      const annotations = annotate(target)
      sidecar.addFrame(world, annotations)
      const copy = target.rgba.slice()
      if (i === middle) middleRgba = copy
      await video.write(copy)
      world.step()
    }
    video.end()
    await video.exited
  } catch (error) {
    video.kill()
    rmSync(tmp.video, { force: true })
    throw error
  }
  if (!middleRgba) throw new EncoderError('the clip has no middle frame')

  const thumbnail = startEncoder(spawn, ffmpegPath, [
    ...rawInput(width, height), '-framerate', '1', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', '-y', tmp.thumbnail,
  ])
  try {
    await thumbnail.write(middleRgba)
    thumbnail.end()
    await thumbnail.exited
  } catch (error) {
    thumbnail.kill()
    rmSync(tmp.video, { force: true })
    rmSync(tmp.thumbnail, { force: true })
    throw error
  }

  const built = sidecar.build()
  writeFileSync(tmp.sidecar, JSON.stringify(built))
  // The sidecar is the last file to appear: a scene is complete only when the three files exist.
  renameSync(tmp.video, files.video)
  renameSync(tmp.thumbnail, files.thumbnail)
  renameSync(tmp.sidecar, files.sidecar)
  return {
    base: scene.base, skipped: false, seconds: scene.seconds, frames: frameCount,
    bytes: { video: sizeOf(files.video), thumbnail: sizeOf(files.thumbnail), sidecar: sizeOf(files.sidecar) },
    events: built.events.length,
  }
}

/** Text of the README that goes next to the media (Spanish: it is documentation). */
export const PACK_README = `# Medios de ejemplo de la Ola 1

Esta carpeta la genera el simulador 3D (\`make media\`). No la edites a mano.

- Todo el material es sintético: cada cuadro sale del mundo 3D. No hay videos ni imágenes reales de la faena.
- No sirve para entrenar modelos de visión. Las personas son cajas sin rasgos.
- Cada escena tiene 3 archivos: \`<base>.mp4\`, \`<base>_miniatura.jpg\` y \`<base>.json\` (anotaciones por cuadro).
- La carpeta no entra en git (ADR 0011).
- \`make dev\` monta esta carpeta en \`/media/ola1\`. Para usar otra carpeta, define \`OLA1_SYNTHETIC_MEDIA_DIR\` en \`.env\`.

Para generar otra vez:

1. Ejecuta \`make media\` para completar las escenas que faltan.
2. Ejecuta \`make media MEDIA_ARGS=--force\` para reemplazar todas las escenas.
`

export function writePackReadme(outDir: string): void {
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'README.md'), PACK_README)
}
