/**
 * Child processes of the edge (ffmpeg for live video and snapshots). Injectable, so the specs need no ffmpeg.
 * Rules: `spawn` with an argument array and no shell; no input is ever read by a shell.
 * The output of ffmpeg is discarded: its error lines can repeat a URL with a credential.
 */
import { spawn } from 'node:child_process'

export interface ChildExit {
  code: number | null
  signal: NodeJS.Signals | null
  /** Set when the process could not start (for example ENOENT). */
  error?: string
}

export interface ChildHandle {
  /** Called once, when the process ends or fails to start. */
  onExit(callback: (exit: ChildExit) => void): void
  /** Sends a signal. A process that has ended ignores it. */
  kill(signal: 'SIGTERM' | 'SIGKILL'): void
}

export type ProcessSpawner = (command: string, args: readonly string[]) => ChildHandle

export const spawnChild: ProcessSpawner = (command, args) => {
  const child = spawn(command, [...args], { stdio: 'ignore', shell: false })
  let done = false
  const callbacks: ((exit: ChildExit) => void)[] = []
  let result: ChildExit | null = null
  const finish = (exit: ChildExit): void => {
    if (done) return
    done = true
    result = exit
    for (const callback of callbacks) callback(exit)
  }
  // Only the error code: the message of a spawn error can repeat the arguments.
  child.once('error', (error: NodeJS.ErrnoException) => finish({ code: null, signal: null, error: error.code ?? 'spawn_failed' }))
  child.once('exit', (code, signal) => finish({ code, signal }))
  return {
    onExit: (callback) => {
      if (result !== null) callback(result)
      else callbacks.push(callback)
    },
    kill: (signal) => {
      if (!done) child.kill(signal)
    },
  }
}

/** RTSP URL with a credential. Throws a `RangeError` that does not repeat the input. */
export function rtspUrlWithCredential(base: string, user: string, password: string, path?: string): string {
  let url: URL
  try {
    url = new URL(base)
  }
  catch {
    throw new RangeError('invalid RTSP URL')
  }
  if (url.protocol !== 'rtsp:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new RangeError('RTSP URL must be rtsp:// without credentials, query or fragment')
  }
  if (path !== undefined) url.pathname = `/${path}`
  url.username = encodeURIComponent(user)
  url.password = encodeURIComponent(password)
  return url.href
}

/**
 * True when a stream URI of a camera (ONVIF `GetStreamUri`) points to the configured RTSP base (same scheme, host
 * and port). The edge adds its read credential only to such a URI: a spoofed camera cannot collect it.
 */
export function sameStreamOrigin(uri: string, base: string): boolean {
  try {
    const a = new URL(uri)
    const b = new URL(base)
    return a.protocol === 'rtsp:' && a.protocol === b.protocol && a.hostname === b.hostname && (a.port || '554') === (b.port || '554')
  }
  catch {
    return false
  }
}
