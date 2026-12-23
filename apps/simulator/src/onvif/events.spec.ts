import { afterEach, describe, expect, it } from 'vitest'
import { parseTopicExpression } from './event-service.ts'
import { PullPointManager, PULLPOINT_LIMITS, TOPICS, topicMatches } from './pullpoint.ts'
import type { Notification } from './pullpoint.ts'
import { NS } from './soap.ts'
import { faultCodes, find, findAll, path, responseBody, soap, startDevice } from './test-support.ts'
import type { DeviceRig, HttpResult } from './test-support.ts'
import { attribute, parseXml } from './xml.ts'
import type { XmlElement } from './xml.ts'

const rigs: DeviceRig[] = []
afterEach(async () => { for (const rig of rigs.splice(0)) await rig.close() })
async function rig(): Promise<DeviceRig> {
  const r = await startDevice()
  rigs.push(r)
  return r
}

const EVENTS = path('p01-ptz1', 'events')

async function subscribe(r: DeviceRig, inner = ''): Promise<{ path: string, result: HttpResult }> {
  const result = await soap(r, EVENTS, `<CreatePullPointSubscription xmlns="${NS.tev}">${inner}</CreatePullPointSubscription>`)
  const address = find(responseBody(result), 'Address')?.text ?? ''
  return { path: address === '' ? '' : new URL(address).pathname, result }
}

function pull(r: DeviceRig, sub: string, timeout = 'PT0S', limit = 10): Promise<HttpResult> {
  return soap(r, sub, `<PullMessages xmlns="${NS.tev}"><Timeout>${timeout}</Timeout><MessageLimit>${limit}</MessageLimit></PullMessages>`)
}

function messages(result: HttpResult): { topic: string, op: string | undefined, data: Record<string, string> }[] {
  return findAll(responseBody(result), 'NotificationMessage').map((m: XmlElement) => ({
    topic: find(m, 'Topic')?.text ?? '',
    op: attribute(find(m, 'Message')?.children.find(c => c.local === 'Message'), 'PropertyOperation'),
    data: Object.fromEntries(findAll(find(m, 'Data')!, 'SimpleItem').map(i => [attribute(i, 'Name') ?? '', attribute(i, 'Value') ?? ''])),
  }))
}

describe('topic expressions', () => {
  const expr = (text: string, dialect = 'http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet') =>
    parseXml(`<wsnt:TopicExpression xmlns:wsnt="${NS.wsnt}" xmlns:tns1="${NS.tns1}" xmlns:x="urn:x" Dialect="${dialect}">${text}</wsnt:TopicExpression>`)

  it('parses alternatives and subtrees and matches topics', () => {
    const filter = parseTopicExpression(expr('tns1:VideoSource/ImageTooDark/ImagingService|tns1:PTZController//.'))
    expect(filter).toEqual([{ path: 'VideoSource/ImageTooDark/ImagingService', descendants: false }, { path: 'PTZController', descendants: true }])
    expect(topicMatches(filter, TOPICS.tooDark)).toBe(true)
    expect(topicMatches(filter, TOPICS.presetReached)).toBe(true)
    expect(topicMatches(filter, TOPICS.tooBlurry)).toBe(false)
  })

  it('refuses unknown namespaces, dialects and malformed paths', () => {
    expect(() => parseTopicExpression(expr('x:VideoSource'))).toThrow(/Unknown topic namespace/)
    expect(() => parseTopicExpression(expr('tns1:VideoSource', 'urn:other'))).toThrow(/dialect/)
    expect(() => parseTopicExpression(expr('tns1:VideoSource/<b>'.replace('<b>', '*')))).toThrow(/Invalid topic expression/)
    expect(() => parseTopicExpression(expr(''))).toThrow(/Invalid topic expression/)
  })
})

describe('pull-point manager', () => {
  const note = (topic: Notification['topic']): Notification => ({ topic, utcTime: 0, operation: 'Changed', source: [], data: [['State', 'true']] })

  it('long poll: resolves on the first message, on timeout with none, and a second pull ends the first', async () => {
    const m = new PullPointManager()
    const sub = m.create('cam', null, Date.now() + 60_000, [])!
    const waiting = m.pull(sub, 5000, 10)
    m.publish('cam', note(TOPICS.tooDark))
    expect(await waiting.result).toHaveLength(1)
    expect(await m.pull(sub, 10, 10).result).toEqual([])
    const first = m.pull(sub, 5000, 10)
    const second = m.pull(sub, 5000, 10)
    expect(await first.result).toEqual([])
    m.unsubscribe(sub)
    expect(await second.result).toBe('closed')
  })

  it('bounds the queue, expires subscriptions and limits them per camera', () => {
    let now = 1000
    const m = new PullPointManager(() => now)
    const sub = m.create('cam', null, 2000, [])!
    for (let i = 0; i < PULLPOINT_LIMITS.maxQueue + 5; i++) m.publish('cam', note(TOPICS.tamper))
    expect(sub.queue).toHaveLength(PULLPOINT_LIMITS.maxQueue)
    expect(sub.dropped).toBe(5)
    for (let i = 1; i < PULLPOINT_LIMITS.maxPerCamera; i++) expect(m.create('cam', null, 2000, [])).not.toBeNull()
    expect(m.create('cam', null, 2000, [])).toBeNull()
    now = 2001
    expect(m.get('cam', sub.id)).toBeUndefined()
    expect(m.count('cam')).toBe(0)
  })
})

describe('events service', () => {
  it('advertises the topic set and the pull-point capabilities', async () => {
    const r = await rig()
    const props = responseBody(await soap(r, EVENTS, `<GetEventProperties xmlns="${NS.tev}"/>`))
    const topicSet = find(props, 'TopicSet')!
    expect(find(topicSet, 'VideoSource')?.ns).toBe(NS.tns1)
    expect(['SignalLoss', 'GlobalSceneChange', 'ImageTooDark', 'ImageTooBlurry', 'Reached'].every(name => find(topicSet, name) !== undefined)).toBe(true)
    expect(attribute(find(find(topicSet, 'SignalLoss')!, 'MessageDescription'), 'IsProperty')).toBe('true')
    const caps = responseBody(await soap(r, EVENTS, `<GetServiceCapabilities xmlns="${NS.tev}"/>`))
    expect(Number(attribute(find(caps, 'Capabilities'), 'MaxPullPoints'))).toBeGreaterThanOrEqual(2)
  })

  it('creates a subscription that starts with Initialized property messages, then returns a Changed message at once', async () => {
    const r = await rig()
    const sub = await subscribe(r, '<InitialTerminationTime>PT2M</InitialTerminationTime>')
    expect(sub.path).toMatch(/^\/onvif\/p01-ptz1\/events_service\/pullpoint\/[A-Za-z0-9_-]{22}$/)
    const created = responseBody(sub.result)
    const ttl = Date.parse(find(created, 'TerminationTime')!.text) - Date.parse(find(created, 'CurrentTime')!.text)
    expect(ttl).toBe(120_000)
    const initial = messages(await pull(r, sub.path))
    expect(initial.map(m => [m.topic, m.op, m.data.State])).toEqual([
      ['tns1:VideoSource/SignalLoss', 'Initialized', 'false'],
      ['tns1:VideoSource/GlobalSceneChange/ImagingService', 'Initialized', 'false'],
      ['tns1:VideoSource/ImageTooDark/ImagingService', 'Initialized', 'false'],
      ['tns1:VideoSource/ImageTooBlurry/ImagingService', 'Initialized', 'false'],
    ])
    const waiting = pull(r, sub.path, 'PT20S')
    await new Promise(resolve => setTimeout(resolve, 50))
    const start = performance.now()
    r.sim.world.setLook('night')
    r.sim.stepOnce()
    const changed = messages(await waiting)
    expect(performance.now() - start).toBeLessThan(2000)
    expect(changed).toEqual([{ topic: 'tns1:VideoSource/ImageTooDark/ImagingService', op: 'Changed', data: { State: 'true' } }])
  })

  it('reports dust under the visibility threshold as too blurry, and manual signal loss and tamper', async () => {
    const r = await rig()
    const sub = await subscribe(r)
    await pull(r, sub.path)
    r.sim.world.setLook('dust', 300)
    r.sim.stepOnce()
    expect(messages(await pull(r, sub.path))).toEqual([])
    r.sim.world.setLook('dust', 60)
    r.sim.stepOnce()
    r.server.devices.setCameraCondition('p01-ptz1', { signalLoss: true, tamper: true })
    const got = messages(await pull(r, sub.path)).map(m => `${m.topic}=${m.data.State}`)
    expect(got).toEqual([
      'tns1:VideoSource/ImageTooBlurry/ImagingService=true',
      'tns1:VideoSource/SignalLoss=true',
      'tns1:VideoSource/GlobalSceneChange/ImagingService=true',
    ])
  })

  it('applies a topic filter, emits PTZPresets/Reached and replays the state on SetSynchronizationPoint', async () => {
    const r = await rig()
    const ptz = path('p01-ptz1', 'ptz')
    const filter = `<Filter><wsnt:TopicExpression xmlns:wsnt="${NS.wsnt}" xmlns:tns1="${NS.tns1}" Dialect="http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet">tns1:PTZController//.</wsnt:TopicExpression></Filter>`
    const sub = await subscribe(r, filter)
    expect(messages(await pull(r, sub.path))).toEqual([])
    await soap(r, ptz, `<SetPreset xmlns="${NS.tptz}"><ProfileToken>profile_1</ProfileToken><PresetName>gate</PresetName></SetPreset>`)
    await soap(r, ptz, `<AbsoluteMove xmlns="${NS.tptz}"><ProfileToken>profile_1</ProfileToken><Position><tt:PanTilt x="0.5" y="0.5"/></Position></AbsoluteMove>`)
    for (let i = 0; i < 100; i++) r.sim.stepOnce()
    await soap(r, ptz, `<GotoPreset xmlns="${NS.tptz}"><ProfileToken>profile_1</ProfileToken><PresetToken>1</PresetToken></GotoPreset>`)
    r.sim.stepOnce()
    expect(messages(await pull(r, sub.path))).toEqual([])
    for (let i = 0; i < 100; i++) r.sim.stepOnce()
    expect(messages(await pull(r, sub.path))).toEqual([
      { topic: 'tns1:PTZController/PTZPresets/Reached', op: undefined, data: { PresetToken: '1', PresetName: 'gate' } },
    ])
    const all = await subscribe(r)
    await pull(r, all.path)
    expect((await soap(r, all.path, `<SetSynchronizationPoint xmlns="${NS.tev}"/>`)).status).toBe(200)
    expect(messages(await pull(r, all.path)).map(m => m.op)).toEqual(['Initialized', 'Initialized', 'Initialized', 'Initialized'])
  })

  it('renews, unsubscribes, expires and limits the number of pull points', async () => {
    const r = await rig()
    const sub = await subscribe(r, '<InitialTerminationTime>PT10S</InitialTerminationTime>')
    const renewed = responseBody(await soap(r, sub.path, `<Renew xmlns="${NS.wsnt}"><TerminationTime>PT5M</TerminationTime></Renew>`))
    expect(Date.parse(find(renewed, 'TerminationTime')!.text) - Date.parse(find(renewed, 'CurrentTime')!.text)).toBe(300_000)
    expect((await soap(r, sub.path, `<Unsubscribe xmlns="${NS.wsnt}"/>`)).status).toBe(200)
    expect(faultCodes(await pull(r, sub.path))).toContain('ter:ResourceUnknown')
    const subs = [] as string[]
    for (let i = 0; i < PULLPOINT_LIMITS.maxPerCamera; i++) subs.push((await subscribe(r)).path)
    expect(faultCodes((await subscribe(r)).result)).toEqual(['env:Receiver', 'ter:Action', 'ter:MaxPullPointsReached'])
    expect(faultCodes(await soap(r, subs[0]!, `<Renew xmlns="${NS.wsnt}"><TerminationTime>2000-01-01T00:00:00Z</TerminationTime></Renew>`))).toContain('ter:InvalidTerminationTime')
    expect(faultCodes(await pull(r, subs[0]!, 'bogus'))).toContain('ter:InvalidArgs')
    expect(faultCodes(await soap(r, EVENTS, `<PullMessages xmlns="${NS.tev}"><Timeout>PT1S</Timeout><MessageLimit>1</MessageLimit></PullMessages>`))).toContain('ter:ActionNotSupported')
  })

  it('ends a pending long poll when the camera is removed or becomes unreachable', async () => {
    const r = await rig()
    const sub = await subscribe(r)
    await pull(r, sub.path)
    const waiting = pull(r, sub.path, 'PT30S')
    await new Promise(resolve => setTimeout(resolve, 50))
    r.server.devices.setDeviceOptions('p01-ptz1', { unreachable: true })
    await expect(waiting).rejects.toThrow(/socket hang up|ECONNRESET/)
    r.server.devices.setDeviceOptions('p01-ptz1', { unreachable: false })
    const again = await subscribe(r)
    await pull(r, again.path)
    const pending = pull(r, again.path, 'PT30S')
    await new Promise(resolve => setTimeout(resolve, 50))
    r.sim.world.removeCamera('p01-ptz1')
    r.sim.stepOnce()
    expect((await pending).status).toBe(500)
  })
})
