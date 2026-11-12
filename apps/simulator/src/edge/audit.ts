/**
 * Append-only audit log of the edge commands. One JSON object per line.
 * Every command is written, accepted or rejected. The log never holds a token or a publish path.
 * Decision: no rotation. A development stack writes a few lines per command.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface CommandAuditEntry {
  at: string
  requestId: string | null
  command: string | null
  cameraId: string | null
  /** `issuedBy.sub` of the request. It is a claim until `verified` is true. */
  issuedBy: string | null
  verified: boolean
  /** `accepted` ran the command. `rejected` did not run it. `ignored` had no valid request to answer. */
  outcome: 'accepted' | 'rejected' | 'ignored'
  status: 'ok' | 'rejected' | 'failed' | null
  errorCode: string | null
  reason: string | null
}

export interface AuditLog {
  append(entry: CommandAuditEntry): void
}

export function createFileAuditLog(file: string): AuditLog {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  return {
    append(entry) {
      appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    },
  }
}
