/**
 * The cameras of the edge, reached over ONVIF only. One `CameraLink` per registry entry.
 * - `ptz` runs a contract PTZ request through ONVIF, waits for the move to end (or a deadline) and answers
 *   with the position read back with `GetStatus`.
 * - Camera health comes from the ONVIF events and the reachability of each device.
 */
import type { PtzRequest } from '@gchub/edge-contract'
import type { Logger } from '../../runtime/context.ts'
import { ZOOM_STEP } from '../commands.ts'
import type { CommandOutcome } from '../commands.ts'
import { clampPose, contractPosition, contractToGeneric, genericToContract } from './calibration.ts'
import { CameraLink } from './camera-link.ts'
import type { CameraHealth } from './camera-link.ts'
import { OnvifClientError } from './client.ts'
import type { OnvifClient, OnvifClientOptions } from './client.ts'
import type { CameraEndpoint } from './registry.ts'

export const MOVE_DEADLINE_MS = 10_000
export const STATUS_POLL_MS = 150

export interface CameraChange {
  cameraId: string
  online: boolean
  /** `null` until the first event pull of a connection, and when nothing changed. */
  health: CameraHealth | null
}

export interface CameraGateway {
  /** Every camera of the registry with its reachability. */
  list(): { cameraId: string, online: boolean }[]
  onChange(listener: (change: CameraChange) => void): () => void
  ptz(request: PtzRequest): Promise<CommandOutcome>
  /**
   * Reachability and RTSP stream URI (from ONVIF `GetStreamUri`, without credentials) of one camera.
   * `null` for a camera that is not in the registry.
   */
  stream(cameraId: string): { online: boolean, uri: string | null } | null
  start(): void
  stop(): Promise<void>
}

export interface OnvifCamerasOptions {
  cameras: readonly CameraEndpoint[]
  username: string
  password: string
  log: Logger
  moveDeadlineMs?: number
  statusPollMs?: number
  /** Passed to every link (tests). */
  link?: { requestTimeoutMs?: number, minBackoffMs?: number, maxBackoffMs?: number, clientFactory?: (o: OnvifClientOptions) => OnvifClient }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

export class OnvifCameras implements CameraGateway {
  readonly #links = new Map<string, CameraLink>()
  readonly #listeners = new Set<(change: CameraChange) => void>()
  /** Last health sent per camera. Missing = nothing sent yet (startup). */
  readonly #lastHealth = new Map<string, string>()
  readonly #busy = new Set<string>()
  readonly #log: Logger
  readonly #deadlineMs: number
  readonly #pollMs: number

  constructor(options: OnvifCamerasOptions) {
    this.#log = options.log
    this.#deadlineMs = options.moveDeadlineMs ?? MOVE_DEADLINE_MS
    this.#pollMs = options.statusPollMs ?? STATUS_POLL_MS
    for (const endpoint of options.cameras) {
      this.#links.set(endpoint.cameraId, new CameraLink({
        cameraId: endpoint.cameraId,
        url: endpoint.url,
        username: options.username,
        password: options.password,
        log: options.log,
        onChange: link => this.#changed(link),
        ...options.link,
      }))
    }
  }

  link(cameraId: string): CameraLink | undefined {
    return this.#links.get(cameraId)
  }

  list(): { cameraId: string, online: boolean }[] {
    return [...this.#links.values()].map(link => ({ cameraId: link.cameraId, online: link.online }))
  }

  stream(cameraId: string): { online: boolean, uri: string | null } | null {
    const link = this.#links.get(cameraId)
    return link === undefined ? null : { online: link.online, uri: link.streamUri }
  }

  onChange(listener: (change: CameraChange) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  start(): void {
    for (const link of this.#links.values()) link.start()
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#links.values()].map(link => link.stop()))
  }

  #changed(link: CameraLink): void {
    let health: CameraHealth | null = null
    if (link.synced) {
      const current = link.health()
      const key = `${current.status}/${current.reason ?? ''}`
      const last = this.#lastHealth.get(link.cameraId)
      // At startup a healthy camera sends nothing; any later change (or a bad start) is reported.
      if (last !== key && !(last === undefined && current.status === 'ok')) health = current
      this.#lastHealth.set(link.cameraId, key)
    }
    const change: CameraChange = { cameraId: link.cameraId, online: link.online, health }
    for (const listener of this.#listeners) {
      try {
        listener(change)
      }
      catch (error) {
        this.#log.error('camera listener failed', { error: error instanceof Error ? error.message : 'unknown' })
      }
    }
  }

  async ptz(request: PtzRequest): Promise<CommandOutcome> {
    const link = this.#links.get(request.cameraId)
    if (link === undefined) return { status: 'rejected', errorCode: 'unknown_camera', result: null, reason: 'camera not found' }
    if (!link.online) return { status: 'rejected', errorCode: 'camera_offline', result: null, reason: 'camera offline' }
    if (!link.hasPtz) return { status: 'rejected', errorCode: 'unsupported', result: null, reason: 'camera has no ptz' }
    if (this.#busy.has(request.cameraId)) return { status: 'rejected', errorCode: 'busy', result: null, reason: 'another ptz command is running' }
    this.#busy.add(request.cameraId)
    try {
      const client = link.client()
      const c = link.calibration
      switch (request.action) {
        case 'move': {
          const now = genericToContract(await client.status(), c)
          const target = clampPose({ pan: now.pan + request.panDelta, tilt: now.tilt + request.tiltDelta, hfov: now.hfov }, c)
          const g = contractToGeneric(target, c)
          await client.absoluteMove({ x: g.x, y: g.y })
          break
        }
        case 'zoom': {
          const now = genericToContract(await client.status(), c)
          const target = clampPose({ ...now, hfov: now.hfov / ZOOM_STEP ** request.zoomDelta }, c)
          await client.absoluteMove({ zoom: contractToGeneric(target, c).zoom })
          break
        }
        case 'preset': {
          try {
            await client.gotoPreset(String(request.presetId))
          }
          catch (error) {
            if (error instanceof OnvifClientError && error.fault) return { status: 'rejected', errorCode: 'unsupported', result: null, reason: 'preset not configured' }
            throw error
          }
          break
        }
        case 'home':
          await client.gotoHome()
          break
      }
      const final = await this.#waitIdle(client)
      return {
        status: 'ok',
        errorCode: null,
        reason: request.reason,
        result: { position: contractPosition(genericToContract(final, c), c) },
      }
    }
    catch (error) {
      this.#log.warn('ptz over onvif failed', { cameraId: request.cameraId, error: error instanceof Error ? error.message : 'unknown' })
      return { status: 'failed', errorCode: link.online ? 'internal' : 'camera_offline', result: null, reason: 'onvif request failed' }
    }
    finally {
      this.#busy.delete(request.cameraId)
    }
  }

  /** Polls GetStatus until the camera is idle or the deadline passes. Returns the last status. */
  async #waitIdle(client: OnvifClient): Promise<{ x: number, y: number, zoom: number }> {
    const deadline = Date.now() + this.#deadlineMs
    let status = await client.status()
    while (status.moving && Date.now() < deadline) {
      await sleep(this.#pollMs)
      status = await client.status()
    }
    return status
  }
}
