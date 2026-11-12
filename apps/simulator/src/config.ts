/** Configuration of the simulator process, from environment variables. Development only. */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const DEFAULT_SCENARIO = fileURLToPath(new URL('../scenarios/p01-turno-normal.json', import.meta.url))

const port = z.coerce.number().int().min(1).max(65535)
const secret = z.string().min(24).max(200)

const envSchema = z.object({
  SIM_SCENARIO: z.string().min(1).max(500).default(DEFAULT_SCENARIO),
  SIM_SEED: z.coerce.number().int().min(0).max(2 ** 31 - 1).default(1),
  SIM_WIDTH: z.coerce.number().int().min(160).max(1920).default(1280),
  SIM_HEIGHT: z.coerce.number().int().min(90).max(1080).default(720),
  /** Folder of the ground-truth ledger and of the evidence files. Never inside the repository. */
  SIM_DATA_DIR: z.string().min(1).max(500).default(join(tmpdir(), 'gchub-sim')),
  /** Control API and console. Loopback by default. In the container: 0.0.0.0, published on 127.0.0.1 only. */
  SIM_CONTROL_HOST: z.string().min(1).max(100).default('127.0.0.1'),
  SIM_CONTROL_PORT: port.default(8700),
  SIM_CONTROL_TOKEN: secret,
  /** Raw frames for the video encoder. Internal network only, never published on the host. */
  SIM_RAW_HOST: z.string().min(1).max(100).default('127.0.0.1'),
  SIM_RAW_PORT: port.default(8710),
  SIM_RAW_TOKEN: secret,
  /** `on`: serve frames to the encoder. `off`: no video (unit tests, hosts without the media server). */
  SIM_VIDEO: z.enum(['on', 'off']).default('on'),
  /** `on`: detector, ledger and evidence. */
  SIM_DETECTOR: z.enum(['on', 'off']).default('on'),
  SIM_FFMPEG_PATH: z.string().min(1).max(300).default('ffmpeg'),
})

export interface SimConfig {
  scenarioPath: string
  seed: number
  width: number
  height: number
  dataDir: string
  control: { host: string, port: number, token: string }
  raw: { host: string, port: number, token: string }
  video: boolean
  detector: boolean
  ffmpegPath: string
}

export class ConfigError extends Error {
  override name = 'ConfigError'
}

/** Reads the configuration. The error names the variables and never includes their values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): SimConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map(issue => issue.path.join('.')))].join(', ')
    throw new ConfigError(`Invalid or missing environment variables: ${names}`)
  }
  const e = parsed.data
  return {
    scenarioPath: e.SIM_SCENARIO,
    seed: e.SIM_SEED,
    width: e.SIM_WIDTH,
    height: e.SIM_HEIGHT,
    dataDir: e.SIM_DATA_DIR,
    control: { host: e.SIM_CONTROL_HOST, port: e.SIM_CONTROL_PORT, token: e.SIM_CONTROL_TOKEN },
    raw: { host: e.SIM_RAW_HOST, port: e.SIM_RAW_PORT, token: e.SIM_RAW_TOKEN },
    video: e.SIM_VIDEO === 'on',
    detector: e.SIM_DETECTOR === 'on',
    ffmpegPath: e.SIM_FFMPEG_PATH,
  }
}
