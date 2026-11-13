/** Configuration of the simulator process, from environment variables. Development only. */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { parseCameraRegistry, RegistryError } from './edge/onvif/registry.ts'
import type { CameraEndpoint } from './edge/onvif/registry.ts'

const DEFAULT_SCENARIO = fileURLToPath(new URL('../scenarios/p01-turno-normal.json', import.meta.url))

const port = z.coerce.number().int().min(1).max(65535)
const secret = z.string().min(24).max(200)
/** An empty variable (for example from a compose default) counts as not set. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(v => (v === '' ? undefined : v), schema.optional())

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
  /**
   * `token` (default): the control API and the console need the token. `off`: no token. Use `off` only when the
   * port is published on 127.0.0.1 (the Compose files do that). The Host allow-list and the cross-site checks
   * stay active in both modes.
   */
  SIM_CONTROL_AUTH: z.enum(['token', 'off']).default('token'),
  /** Raw frames for the video encoder. Internal network only, never published on the host. */
  SIM_RAW_HOST: z.string().min(1).max(100).default('127.0.0.1'),
  SIM_RAW_PORT: port.default(8710),
  SIM_RAW_TOKEN: secret,
  /** `on`: serve frames to the encoder. `off`: no video (unit tests, hosts without the media server). */
  SIM_VIDEO: z.enum(['on', 'off']).default('on'),
  /** `on`: detector, ledger and evidence. */
  SIM_DETECTOR: z.enum(['on', 'off']).default('on'),
  SIM_FFMPEG_PATH: z.string().min(1).max(300).default('ffmpeg'),
  /** `on`: simulated edge device (MQTT with mutual TLS, outbox, evidence upload, commands). */
  SIM_EDGE: z.enum(['on', 'off']).default('off'),
  SIM_EDGE_POINT: z.string().regex(/^P-\d{2}$/).default('P-01'),
  SIM_EDGE_MQTT_URL: z.string().max(200).regex(/^mqtts:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/).default('mqtts://mqtt:8883'),
  /** Folder with ca.crt, client.crt, client.key and cmd-signing.pub. Default: /pki/edge/<point>. */
  SIM_EDGE_TLS_DIR: optional(z.string().min(1).max(500)),
  /** Base URL of the cloud HTTP API that receives the evidence files. Without it, nothing is uploaded. */
  SIM_EDGE_CLOUD_URL: optional(z.url({ protocol: /^https?$/ }).max(300)),
  SIM_EDGE_UPLOAD_TOKEN: optional(secret),
  /** `onvif`: the edge drives the cameras through ONVIF (default). `world`: direct calls (unit tests). */
  SIM_EDGE_CAMERA_MODE: z.enum(['onvif', 'world']).default('onvif'),
  /**
   * RTSP base of the cloud media relay (Fase 6, ADR 0019). The edge pushes live video only here, never to a URL
   * of a command. Without it, `live.start` answers `unsupported`.
   */
  SIM_EDGE_RELAY_URL: optional(z.string().max(200).regex(/^rtsp:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/)),
  /** Read credential of the camera streams (site media server). Live video and snapshots need it. */
  SIM_EDGE_RTSP_USER: optional(z.string().regex(/^[A-Za-z0-9._-]{1,32}$/)),
  SIM_EDGE_RTSP_PASS: optional(secret),
  /** Toxiproxy API of the link container (Fase 7). Fixed URL of the site network. Without it, link faults are unavailable. */
  SIM_LINK_URL: optional(z.string().max(200).regex(/^http:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/)),
  SIM_LINK_TOKEN: optional(secret),
  /** Folder with the test identities of the identity faults (`<name>/{ca.crt,client.crt,client.key}`). */
  SIM_EDGE_TEST_PKI_DIR: z.string().min(1).max(500).default('/pki/test'),
  /** Static camera registry. Default: the scenario cameras on the ONVIF server of this process. */
  SIM_EDGE_CAMERAS: optional(z.string().min(1).max(2000)),
  /** Simulated ONVIF devices (one per camera). Internal network only, never published on the host by default. */
  SIM_ONVIF: z.enum(['on', 'off']).default('off'),
  SIM_ONVIF_HOST: z.string().min(1).max(100).default('127.0.0.1'),
  SIM_ONVIF_PORT: port.default(8720),
  SIM_ONVIF_USER: optional(z.string().regex(/^[A-Za-z0-9._-]{1,32}$/)),
  SIM_ONVIF_PASS: optional(secret),
  /** Legacy WS-UsernameToken (Profile S). Off by default: HTTP Digest only. */
  SIM_ONVIF_ALLOW_WSSE: z.enum(['on', 'off']).default('off'),
  /** Also offer Digest MD5 (old clients). Off by default: SHA-256 only. */
  SIM_ONVIF_DIGEST_MD5: z.enum(['on', 'off']).default('off'),
  /** RTSP base of the site media server returned by GetStreamUri. Never with credentials. */
  SIM_ONVIF_RTSP_BASE: z.string().max(200).regex(/^rtsp:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/).default('rtsp://127.0.0.1:8554'),
}).superRefine((env, ctx) => {
  if ((env.SIM_EDGE_RTSP_USER === undefined) !== (env.SIM_EDGE_RTSP_PASS === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'set both or none', path: ['SIM_EDGE_RTSP_PASS'] })
  }
  if (env.SIM_EDGE_RELAY_URL !== undefined && env.SIM_EDGE_RTSP_USER === undefined) {
    ctx.addIssue({ code: 'custom', message: 'required with SIM_EDGE_RELAY_URL', path: ['SIM_EDGE_RTSP_USER'] })
  }
  if (env.SIM_EDGE === 'on' && env.SIM_EDGE_CLOUD_URL !== undefined && env.SIM_EDGE_UPLOAD_TOKEN === undefined) {
    ctx.addIssue({ code: 'custom', message: 'required with SIM_EDGE_CLOUD_URL', path: ['SIM_EDGE_UPLOAD_TOKEN'] })
  }
  const needsCredentials = env.SIM_ONVIF === 'on' || (env.SIM_EDGE === 'on' && env.SIM_EDGE_CAMERA_MODE === 'onvif')
  if (needsCredentials && env.SIM_ONVIF_USER === undefined) ctx.addIssue({ code: 'custom', message: 'required', path: ['SIM_ONVIF_USER'] })
  if (needsCredentials && env.SIM_ONVIF_PASS === undefined) ctx.addIssue({ code: 'custom', message: 'required', path: ['SIM_ONVIF_PASS'] })
  if (env.SIM_LINK_URL !== undefined && env.SIM_LINK_TOKEN === undefined) {
    ctx.addIssue({ code: 'custom', message: 'required with SIM_LINK_URL', path: ['SIM_LINK_TOKEN'] })
  }
  if (env.SIM_EDGE_CAMERAS !== undefined) {
    try {
      parseCameraRegistry(env.SIM_EDGE_CAMERAS, env.SIM_EDGE_POINT)
    }
    catch (error) {
      if (!(error instanceof RegistryError)) throw error
      ctx.addIssue({ code: 'custom', message: error.message, path: ['SIM_EDGE_CAMERAS'] })
    }
  }
})

export interface SimConfig {
  scenarioPath: string
  seed: number
  width: number
  height: number
  dataDir: string
  control: { host: string, port: number, token: string, auth: 'token' | 'off' }
  raw: { host: string, port: number, token: string }
  video: boolean
  detector: boolean
  ffmpegPath: string
  /** Always set by `loadConfig`. Optional so that hand-made test configs need not carry it. */
  edge?: EdgeConfig
  /** Always set by `loadConfig`. Optional for the same reason. */
  onvif?: OnvifConfig
  /** Link controller (Toxiproxy), or `null`. */
  link?: { url: string, token: string } | null
}

export interface OnvifConfig {
  enabled: boolean
  host: string
  port: number
  /** Device credentials. The edge uses the same ones. `null` only when nothing needs them. */
  username: string | null
  password: string | null
  allowWsse: boolean
  digestAlgorithms: ('SHA-256' | 'MD5')[]
  rtspBase: string
}

export interface EdgeConfig {
  enabled: boolean
  point: string
  mqttUrl: string
  tlsDir: string
  /** Without a cloud URL the edge skips the evidence upload. */
  cloudUrl: string | null
  uploadToken: string | null
  cameraMode: 'onvif' | 'world'
  /** Static ONVIF registry, or `null` for the default derived from the scenario. */
  cameras: CameraEndpoint[] | null
  /** RTSP base of the cloud media relay, or `null`: no live video. */
  relayUrl: string | null
  /** Read credential of the camera streams, or `null`: no live video and no snapshots. */
  cameraCredential: { user: string, password: string } | null
  /** Folder of the test identities used by the identity faults. */
  testIdentityDir: string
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
    control: { host: e.SIM_CONTROL_HOST, port: e.SIM_CONTROL_PORT, token: e.SIM_CONTROL_TOKEN, auth: e.SIM_CONTROL_AUTH },
    raw: { host: e.SIM_RAW_HOST, port: e.SIM_RAW_PORT, token: e.SIM_RAW_TOKEN },
    video: e.SIM_VIDEO === 'on',
    detector: e.SIM_DETECTOR === 'on',
    ffmpegPath: e.SIM_FFMPEG_PATH,
    edge: {
      enabled: e.SIM_EDGE === 'on',
      point: e.SIM_EDGE_POINT,
      mqttUrl: e.SIM_EDGE_MQTT_URL,
      tlsDir: e.SIM_EDGE_TLS_DIR ?? `/pki/edge/${e.SIM_EDGE_POINT}`,
      cloudUrl: e.SIM_EDGE_CLOUD_URL ?? null,
      uploadToken: e.SIM_EDGE_UPLOAD_TOKEN ?? null,
      cameraMode: e.SIM_EDGE_CAMERA_MODE,
      cameras: e.SIM_EDGE_CAMERAS === undefined ? null : parseCameraRegistry(e.SIM_EDGE_CAMERAS, e.SIM_EDGE_POINT),
      relayUrl: e.SIM_EDGE_RELAY_URL ?? null,
      testIdentityDir: e.SIM_EDGE_TEST_PKI_DIR,
      cameraCredential: e.SIM_EDGE_RTSP_USER !== undefined && e.SIM_EDGE_RTSP_PASS !== undefined ? { user: e.SIM_EDGE_RTSP_USER, password: e.SIM_EDGE_RTSP_PASS } : null,
    },
    link: e.SIM_LINK_URL !== undefined && e.SIM_LINK_TOKEN !== undefined ? { url: e.SIM_LINK_URL, token: e.SIM_LINK_TOKEN } : null,
    onvif: {
      enabled: e.SIM_ONVIF === 'on',
      host: e.SIM_ONVIF_HOST,
      port: e.SIM_ONVIF_PORT,
      username: e.SIM_ONVIF_USER ?? null,
      password: e.SIM_ONVIF_PASS ?? null,
      allowWsse: e.SIM_ONVIF_ALLOW_WSSE === 'on',
      digestAlgorithms: e.SIM_ONVIF_DIGEST_MD5 === 'on' ? ['SHA-256', 'MD5'] : ['SHA-256'],
      rtspBase: e.SIM_ONVIF_RTSP_BASE,
    },
  }
}
