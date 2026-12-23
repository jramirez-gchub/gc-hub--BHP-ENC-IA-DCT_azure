/**
 * ONVIF Events service (ver10/events/wsdl) with pull-point subscriptions (Profile T).
 * Topic filters use the ConcreteSet dialect: alternatives with `|` and the `//.` suffix for a subtree.
 */
import { serviceUrl } from './context.ts'
import type { OpContext, Operation } from './context.ts'
import { eventCapabilities } from './device-service.ts'
import { PULLPOINT_LIMITS } from './pullpoint.ts'
import type { Notification, Subscription, TopicMatcher } from './pullpoint.ts'
import { faults, NS, SoapFault } from './soap.ts'
import { isoUtc, parseDuration, parseTerminationTime } from './time.ts'
import { child, el, resolveQName, textOf } from './xml.ts'
import type { XmlElement, XmlFragment } from './xml.ts'

export const DIALECT_CONCRETE_SET = 'http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet'
const DIALECT_WSN_CONCRETE = 'http://docs.oasis-open.org/wsn/t-1/TopicExpression/Concrete'
const DIALECT_WSN_SIMPLE = 'http://docs.oasis-open.org/wsn/t-1/TopicExpression/Simple'
const DIALECTS = new Set([DIALECT_CONCRETE_SET, DIALECT_WSN_CONCRETE, DIALECT_WSN_SIMPLE])
const MAX_EXPRESSION = 1024

function subscriptionUrl(ctx: OpContext, id: string): string {
  return `${serviceUrl(ctx, 'events')}/pullpoint/${id}`
}

/** Parses a topic expression. Every prefix must resolve to the ONVIF topic namespace. */
export function parseTopicExpression(element: XmlElement): TopicMatcher[] {
  const dialect = element.attributes.find(a => a.ns === '' && a.local === 'Dialect')?.value ?? DIALECT_CONCRETE_SET
  if (!DIALECTS.has(dialect)) throw faults.invalidArg('InvalidTopicExpression', 'Topic expression dialect not supported')
  const text = element.text.trim()
  if (text.length === 0 || text.length > MAX_EXPRESSION) throw faults.invalidArg('InvalidTopicExpression', 'Invalid topic expression')
  const matchers: TopicMatcher[] = []
  for (const part of text.split('|')) {
    let item = part.trim()
    const descendants = item.endsWith('//.')
    if (descendants) {
      if (dialect !== DIALECT_CONCRETE_SET && dialect !== DIALECT_WSN_CONCRETE) throw faults.invalidArg('InvalidTopicExpression', 'Invalid topic expression')
      item = item.slice(0, -3)
    }
    const slash = item.indexOf('/')
    const head = slash === -1 ? item : item.slice(0, slash)
    const rest = slash === -1 ? '' : item.slice(slash)
    const resolved = resolveQName(element, head)
    if (resolved === null || resolved.ns !== NS.tns1 || !/^[A-Za-z][A-Za-z0-9]*$/.test(resolved.local)) {
      throw faults.invalidArg('InvalidTopicExpression', 'Unknown topic namespace')
    }
    if (rest !== '' && !/^(?:\/[A-Za-z][A-Za-z0-9]*)+$/.test(rest)) throw faults.invalidArg('InvalidTopicExpression', 'Invalid topic expression')
    if (dialect === DIALECT_WSN_SIMPLE && rest !== '') throw faults.invalidArg('InvalidTopicExpression', 'Invalid topic expression')
    matchers.push({ path: `${resolved.local}${rest}`, descendants: descendants || dialect === DIALECT_WSN_SIMPLE })
    if (matchers.length > 16) throw faults.invalidArg('InvalidTopicExpression', 'Too many topic alternatives')
  }
  return matchers
}

function notificationMessage(n: Notification): XmlFragment {
  const items = (pairs: readonly (readonly [string, string])[]): XmlFragment[] =>
    pairs.map(([name, value]) => el('tt:SimpleItem', { Name: name, Value: value }))
  return el('wsnt:NotificationMessage', null,
    el('wsnt:Topic', { Dialect: DIALECT_CONCRETE_SET }, `tns1:${n.topic}`),
    el('wsnt:Message', null,
      el('tt:Message', { UtcTime: isoUtc(n.utcTime), PropertyOperation: n.operation ?? undefined },
        el('tt:Source', null, ...items(n.source)),
        el('tt:Data', null, ...items(n.data)),
      ),
    ),
  )
}

function subscription(ctx: OpContext): Subscription {
  const id = ctx.subscriptionId
  const sub = id === null ? undefined : ctx.pullpoints.get(ctx.cameraId, id)
  if (sub === undefined) throw new SoapFault('Sender', ['InvalidArgVal', 'ResourceUnknown'], 'Unknown or expired subscription')
  return sub
}

function clampTermination(requested: number, now: number): number {
  return Math.min(now + PULLPOINT_LIMITS.maxTerminationMs, Math.max(now + PULLPOINT_LIMITS.minTerminationMs, requested))
}

function createPullPointSubscription(ctx: OpContext): XmlFragment {
  const now = ctx.devices.deviceNow(ctx.cameraId)
  const filterEl = child(ctx.operation, NS.tev, 'Filter')
  let filter: TopicMatcher[] | null = null
  for (const f of filterEl?.children ?? []) {
    if (f.ns === NS.wsnt && f.local === 'TopicExpression') filter = [...(filter ?? []), ...parseTopicExpression(f)]
    else if (f.ns === NS.wsnt && f.local === 'MessageContent') throw faults.invalidArg('InvalidMessageContentExpression', 'Message content filters are not supported')
    else throw faults.invalidArg('InvalidFilter', 'Unknown filter')
  }
  const terminationText = textOf(child(ctx.operation, NS.tev, 'InitialTerminationTime'))
  let expiresAt = now + PULLPOINT_LIMITS.defaultTerminationMs
  if (terminationText !== undefined) {
    const parsed = parseTerminationTime(terminationText, now)
    if (parsed === null || parsed <= now) throw faults.invalidArg('InvalidTerminationTime', 'Invalid termination time')
    expiresAt = clampTermination(parsed, now)
  }
  // The subscription manager uses the wall clock; the device clock offset only changes the reported times.
  const offset = ctx.devices.options(ctx.cameraId).clockOffsetMs
  const sub = ctx.pullpoints.create(ctx.cameraId, filter, expiresAt - offset, ctx.devices.propertyNotifications(ctx.cameraId))
  if (sub === null) throw faults.action('MaxPullPointsReached', 'Maximum number of pull points reached')
  return el('tev:CreatePullPointSubscriptionResponse', null,
    el('tev:SubscriptionReference', null, el('wsa:Address', null, subscriptionUrl(ctx, sub.id))),
    el('wsnt:CurrentTime', null, isoUtc(now)),
    el('wsnt:TerminationTime', null, isoUtc(expiresAt)),
  )
}

async function pullMessages(ctx: OpContext): Promise<XmlFragment> {
  const sub = subscription(ctx)
  const timeoutText = textOf(child(ctx.operation, NS.tev, 'Timeout'))
  const limitText = textOf(child(ctx.operation, NS.tev, 'MessageLimit'))
  const timeoutMs = timeoutText === undefined ? null : parseDuration(timeoutText)
  if (timeoutMs === null) throw faults.invalidArg('InvalidArgs', 'Invalid Timeout')
  if (limitText === undefined || !/^\d{1,6}$/.test(limitText) || Number(limitText) < 1) throw faults.invalidArg('InvalidArgs', 'Invalid MessageLimit')
  const pull = ctx.pullpoints.pull(sub, timeoutMs, Number(limitText))
  ctx.onAbort(pull.cancel)
  const result = await pull.result
  if (result === 'closed') throw new SoapFault('Receiver', ['Action', 'ResourceUnknown'], 'The subscription ended')
  const now = ctx.devices.deviceNow(ctx.cameraId)
  const offset = ctx.devices.options(ctx.cameraId).clockOffsetMs
  return el('tev:PullMessagesResponse', null,
    el('tev:CurrentTime', null, isoUtc(now)),
    el('tev:TerminationTime', null, isoUtc(sub.expiresAt + offset)),
    ...result.map(notificationMessage),
  )
}

function renew(ctx: OpContext): XmlFragment {
  const sub = subscription(ctx)
  const now = ctx.devices.deviceNow(ctx.cameraId)
  const offset = ctx.devices.options(ctx.cameraId).clockOffsetMs
  const text = textOf(child(ctx.operation, NS.wsnt, 'TerminationTime'))
  const requested = text === undefined ? now + PULLPOINT_LIMITS.defaultTerminationMs : parseTerminationTime(text, now)
  if (requested === null || requested <= now) throw faults.invalidArg('InvalidTerminationTime', 'Invalid termination time')
  const expiresAt = clampTermination(requested, now)
  sub.expiresAt = expiresAt - offset
  return el('wsnt:RenewResponse', null,
    el('wsnt:TerminationTime', null, isoUtc(expiresAt)),
    el('wsnt:CurrentTime', null, isoUtc(now)),
  )
}

function unsubscribe(ctx: OpContext): XmlFragment {
  ctx.pullpoints.unsubscribe(subscription(ctx))
  return el('wsnt:UnsubscribeResponse')
}

function setSynchronizationPoint(ctx: OpContext): XmlFragment {
  const sub = subscription(ctx)
  for (const n of ctx.devices.propertyNotifications(ctx.cameraId)) ctx.pullpoints.push(sub, n)
  return el('tev:SetSynchronizationPointResponse')
}

function messageDescription(source: [string, string], data: readonly [string, string][], isProperty: boolean): XmlFragment {
  return el('tt:MessageDescription', { IsProperty: isProperty },
    el('tt:Source', null, el('tt:SimpleItemDescription', { Name: source[0], Type: source[1] })),
    el('tt:Data', null, ...data.map(([name, type]) => el('tt:SimpleItemDescription', { Name: name, Type: type }))),
  )
}

function getEventProperties(): XmlFragment {
  const state = (): XmlFragment => messageDescription(['Source', 'tt:ReferenceToken'], [['State', 'xs:boolean']], true)
  const leaf = (name: string, description: XmlFragment): XmlFragment => el(name, { 'wstop:topic': true }, description)
  return el('tev:GetEventPropertiesResponse', null,
    el('tev:TopicNamespaceLocation', null, 'http://www.onvif.org/onvif/ver10/topics/topicns.xml'),
    el('wsnt:FixedTopicSet', null, true),
    el('wstop:TopicSet', null,
      el('tns1:VideoSource', null,
        leaf('SignalLoss', state()),
        el('GlobalSceneChange', null, leaf('ImagingService', state())),
        el('ImageTooDark', null, leaf('ImagingService', state())),
        el('ImageTooBlurry', null, leaf('ImagingService', state())),
      ),
      el('tns1:PTZController', null,
        el('PTZPresets', null,
          leaf('Reached', messageDescription(['PTZConfigurationToken', 'tt:ReferenceToken'], [['PresetToken', 'tt:ReferenceToken'], ['PresetName', 'xs:string']], false)),
        ),
      ),
    ),
    el('wsnt:TopicExpressionDialect', null, DIALECT_CONCRETE_SET),
    el('wsnt:TopicExpressionDialect', null, DIALECT_WSN_CONCRETE),
    el('tev:MessageContentFilterDialect', null, 'http://www.onvif.org/ver10/tev/messageContentFilter/ItemFilter'),
    el('tev:MessageContentSchemaLocation', null, 'http://www.onvif.org/onvif/ver10/schema/onvif.xsd'),
  )
}

export const EVENT_OPERATIONS: readonly Operation[] = [
  { ns: NS.tev, local: 'GetServiceCapabilities', services: ['events'], handler: () => el('tev:GetServiceCapabilitiesResponse', null, eventCapabilities()) },
  { ns: NS.tev, local: 'GetEventProperties', services: ['events'], handler: getEventProperties },
  { ns: NS.tev, local: 'CreatePullPointSubscription', services: ['events'], handler: createPullPointSubscription },
  { ns: NS.tev, local: 'PullMessages', services: ['pullpoint'], handler: pullMessages },
  { ns: NS.tev, local: 'SetSynchronizationPoint', services: ['pullpoint'], handler: setSynchronizationPoint },
  { ns: NS.wsnt, local: 'Renew', services: ['pullpoint'], handler: renew },
  { ns: NS.wsnt, local: 'Unsubscribe', services: ['pullpoint'], handler: unsubscribe },
]
