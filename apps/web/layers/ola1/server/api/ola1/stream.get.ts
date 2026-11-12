import { requirePermission } from '~~/server/utils/authz'
import type { StreamEvent } from '../../../shared/ola1'
import { inScope } from '../../../shared/ola1-compute'
import { edgeModeActive } from '../../edge/config'
import { currentFinding, ola1Dataset, ola1State, pointScope } from '../../utils/ola1-mock'
import { listItem } from '../../utils/ola1-views'

const HEARTBEAT_MS = 25_000
// The stream closes after 5 min. The browser reconnects and the auth middleware checks the session again.
const MAX_STREAM_MS = 5 * 60_000
// Mock mode: replays the newest critical finding once, so the feed shows a new alert.
const DEMO_FINDING_AFTER_MS = 20_000
// Open streams per user (several tabs and the videowall). More streams get 429.
const MAX_STREAMS_PER_USER = 5

/** Server-sent events for P1 and P2 (FD-4). Only events inside the user scope are sent. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const ds = await ola1Dataset()
  const scope = pointScope(ds, auth)
  const state = ola1State()
  const sub = auth.user.sub
  const open = state.streams.get(sub) ?? 0
  if (open >= MAX_STREAMS_PER_USER) {
    throw createError({ statusCode: 429, statusMessage: 'Too many open streams' })
  }
  state.streams.set(sub, open + 1)
  const stream = createEventStream(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const send = (message: StreamEvent) => {
    void stream.push({ event: message.event, data: JSON.stringify(message.data) })
  }
  const listener = (message: StreamEvent) => {
    if (message.event === 'finding.updated') {
      const finding = ds.findingsById.get(message.data.id)
      if (!finding || !inScope(scope, finding.pointId)) return
    }
    if ((message.event === 'finding.created' || message.event === 'point.status') && !inScope(scope, message.event === 'point.status' ? message.data.id : message.data.pointId)) return
    send(message)
  }
  state.listeners.add(listener)

  const heartbeat = setInterval(() => send({ event: 'heartbeat', data: { at: new Date().toISOString() } }), HEARTBEAT_MS)
  // Sim mode: the live edge sends real `finding.created` events. No replay of a fixture finding.
  const demo = edgeModeActive() ? undefined : setTimeout(() => {
    const newest = ds.findings
      .filter(f => f.severity === 'critical' && f.publishedAt && inScope(scope, f.pointId))
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0]
    if (newest) send({ event: 'finding.created', data: listItem(ds, currentFinding(newest)) })
  }, DEMO_FINDING_AFTER_MS)
  const lifetime = setTimeout(() => void stream.close(), MAX_STREAM_MS)
  // A change of the point scope of this user closes the stream. The browser reconnects with the new scope.
  const close = () => void stream.close()
  const closers = state.streamClosers.get(sub) ?? new Set()
  closers.add(close)
  state.streamClosers.set(sub, closers)

  stream.onClosed(() => {
    clearInterval(heartbeat)
    clearTimeout(demo)
    clearTimeout(lifetime)
    state.listeners.delete(listener)
    closers.delete(close)
    if (!closers.size) state.streamClosers.delete(sub)
    const left = (state.streams.get(sub) ?? 1) - 1
    if (left > 0) state.streams.set(sub, left)
    else state.streams.delete(sub)
  })

  send({ event: 'kpi.refreshed', data: { dataAsOf: ds.dataAsOf, nextRefreshAt: new Date(Date.parse(ds.dataAsOf) + 30 * 60_000).toISOString() } })
  return stream.send()
})
