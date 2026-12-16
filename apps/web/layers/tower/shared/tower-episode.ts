// Text of the duration of a finding (ADR 0034). A real edge sends one finding per episode of a person without helmet
// or vest: "Sin casco durante 4 min 12 s" once it ends, "en curso desde 13:05" while it lasts. A finding of the
// simulator or of an older edge is a point event (closed at the instant of the capture, or never closed) and keeps the
// text of its clip. Pure: the spec runs without a DOM.
import type { EventTypeId } from './tower'
import { TIME_ZONE } from './tower'

const clock = new Intl.DateTimeFormat('es-CL', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** Words of the state of the person, by event type. Other types use the generic text. */
const STATE_LABEL: Partial<Record<EventTypeId, string>> = {
  no_helmet: 'Sin casco',
  no_vest: 'Sin chaleco',
}

/** `45 s`, `4 min 12 s`, `1 h 05 min`. Seconds are rounded down; a negative or non-finite value is 0 s. */
export function fmtEpisodeDuration(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  if (total < 60) return `${total} s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} min ${total % 60} s`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

export interface EpisodeInput {
  typeId: EventTypeId
  capturedAt: string
  closedAt: string | null
  evidence: { clipSeconds: number }
}

export type EpisodeText
  = | { kind: 'closed', text: string, seconds: number }
    | { kind: 'open', text: string }
    | { kind: 'point', text: string }

/**
 * - closed (`closedAt` more than 1 s after the capture): "Sin casco durante 4 min 12 s";
 * - open and without a clip (a real edge announces no clip for an episode): "Sin casco, en curso desde 13:05";
 * - otherwise a point event: "Clip de 10 s" (the text of before), or "Evento puntual" when the clip is 0 s.
 *
 * The test is only on the data: a finding of the seed or of the simulator closes at the instant of its capture, so it
 * is a point event.
 */
export function episodeText(f: EpisodeInput): EpisodeText {
  const label = STATE_LABEL[f.typeId]
  const start = Date.parse(f.capturedAt)
  if (f.closedAt !== null) {
    const seconds = Math.max(0, Math.round((Date.parse(f.closedAt) - start) / 1000))
    if (seconds > 1) return { kind: 'closed', seconds, text: label ? `${label} durante ${fmtEpisodeDuration(seconds)}` : `Episodio de ${fmtEpisodeDuration(seconds)}` }
  }
  else if (f.evidence.clipSeconds === 0) {
    return { kind: 'open', text: `${label ? `${label}, e` : 'E'}n curso desde ${clock.format(new Date(start))}` }
  }
  return { kind: 'point', text: f.evidence.clipSeconds > 0 ? `Clip de ${f.evidence.clipSeconds} s` : 'Evento puntual' }
}
