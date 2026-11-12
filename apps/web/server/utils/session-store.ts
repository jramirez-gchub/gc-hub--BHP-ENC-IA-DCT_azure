import { randomBytes } from 'node:crypto'
import { valkey } from './valkey'

/** Idle timeout (sliding) and absolute lifetime of a server session. */
export const IDLE_SECONDS = 30 * 60
export const ABSOLUTE_SECONDS = 8 * 60 * 60

export interface ServerSession {
  sub: string
  /** Authoritative roles. Updated on every token refresh (the cookie copy is display only). */
  roles: string[]
  accessToken: string
  accessExpiresAt: number
  refreshToken?: string
  idToken?: string
  createdAt: number
}

const key = (sid: string) => `gchub:session:${sid}`

function ttlFor(session: ServerSession): number {
  const absoluteLeft = Math.floor((session.createdAt + ABSOLUTE_SECONDS * 1000 - Date.now()) / 1000)
  return Math.min(IDLE_SECONDS, absoluteLeft)
}

export async function createServerSession(data: Omit<ServerSession, 'createdAt'>): Promise<string> {
  const sid = randomBytes(32).toString('base64url')
  const session: ServerSession = { ...data, createdAt: Date.now() }
  await valkey().set(key(sid), JSON.stringify(session), 'EX', IDLE_SECONDS)
  return sid
}

/** Returns the session and extends the idle timeout, or null if expired or revoked. */
export async function getServerSession(sid: string, touch = true): Promise<ServerSession | null> {
  const raw = await valkey().get(key(sid))
  if (!raw) return null
  const session = JSON.parse(raw) as ServerSession
  const ttl = ttlFor(session)
  if (ttl <= 0) {
    await destroyServerSession(sid)
    return null
  }
  if (touch) await valkey().expire(key(sid), ttl)
  return session
}

export async function updateServerSession(sid: string, session: ServerSession): Promise<void> {
  const ttl = ttlFor(session)
  // XX: write only if the session still exists, so a concurrent logout is never undone.
  if (ttl > 0) await valkey().set(key(sid), JSON.stringify(session), 'EX', ttl, 'XX')
}

export async function destroyServerSession(sid: string): Promise<void> {
  await valkey().del(key(sid))
}

// --- One-time OIDC login state (PKCE verifier + nonce), 10 min ---
interface LoginState { codeVerifier: string, nonce: string, returnTo: string }
const loginKey = (state: string) => `gchub:oidc:${state}`

export async function saveLoginState(state: string, data: LoginState): Promise<void> {
  await valkey().set(loginKey(state), JSON.stringify(data), 'EX', 600)
}

export async function takeLoginState(state: string): Promise<LoginState | null> {
  const raw = await valkey().getdel(loginKey(state))
  return raw ? (JSON.parse(raw) as LoginState) : null
}
