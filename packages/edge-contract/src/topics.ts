import { POINT_ID } from './ids.ts'
import { CONTRACT_VERSION, TOPIC_PREFIX } from './version.ts'

/** Commands of contract v0.1. Consumers that map every command keep this type. */
export const COMMAND_NAMES = ['ptz', 'live.start', 'live.stop', 'snapshot', 'config.apply'] as const
export type CommandName = (typeof COMMAND_NAMES)[number]
/**
 * Every command of contract v0.2, including `evidence.fetch`, and `mlac` of v2.2. `COMMAND_NAMES` stays as in v0.1 so that code that
 * maps all commands still compiles. Builders and the parser accept `AnyCommandName`.
 */
export const ALL_COMMAND_NAMES = [...COMMAND_NAMES, 'evidence.fetch', 'mlac'] as const
export type AnyCommandName = (typeof ALL_COMMAND_NAMES)[number]

export const TOPIC_KINDS = [
  'state',
  'inventory',
  'obs',
  'finding',
  'evidence',
  'health',
  'tel',
  'cmd_req',
  'cmd_res',
  'cfg_zones',
  'cfg_rules',
  'cfg_ack',
  // Contract 2.1
  'cfg_release',
  'update',
] as const
export type TopicKind = (typeof TOPIC_KINDS)[number]

export type Direction = 'edge_to_cloud' | 'cloud_to_edge'
export type Qos = 0 | 1

export interface TopicSpec {
  /** Pattern with placeholders, as written in asyncapi.yaml. */
  pattern: string
  direction: Direction
  qos: Qos
  retain: boolean
}

const base = `${TOPIC_PREFIX}/{pointId}`

/** QoS and retain flag per topic kind (draft protocol, section 4.1). */
export const TOPIC_SPECS: Record<TopicKind, TopicSpec> = {
  state: { pattern: `${base}/state`, direction: 'edge_to_cloud', qos: 1, retain: true },
  inventory: { pattern: `${base}/inventory`, direction: 'edge_to_cloud', qos: 1, retain: true },
  obs: { pattern: `${base}/obs`, direction: 'edge_to_cloud', qos: 1, retain: false },
  finding: { pattern: `${base}/evt/finding`, direction: 'edge_to_cloud', qos: 1, retain: false },
  evidence: { pattern: `${base}/evt/evidence`, direction: 'edge_to_cloud', qos: 1, retain: false },
  health: { pattern: `${base}/evt/health`, direction: 'edge_to_cloud', qos: 1, retain: false },
  tel: { pattern: `${base}/tel`, direction: 'edge_to_cloud', qos: 0, retain: false },
  cmd_req: { pattern: `${base}/cmd/{name}/req`, direction: 'cloud_to_edge', qos: 1, retain: false },
  cmd_res: { pattern: `${base}/cmd/{name}/res`, direction: 'edge_to_cloud', qos: 1, retain: false },
  cfg_zones: { pattern: `${base}/cfg/zones`, direction: 'cloud_to_edge', qos: 1, retain: true },
  cfg_rules: { pattern: `${base}/cfg/rules`, direction: 'cloud_to_edge', qos: 1, retain: true },
  cfg_ack: { pattern: `${base}/cfg/ack`, direction: 'edge_to_cloud', qos: 1, retain: false },
  cfg_release: { pattern: `${base}/cfg/release`, direction: 'cloud_to_edge', qos: 1, retain: true },
  update: { pattern: `${base}/evt/update`, direction: 'edge_to_cloud', qos: 1, retain: false },
}

/** Message Expiry of a command request, in seconds (draft protocol, section 4.2). */
export const COMMAND_MESSAGE_EXPIRY_SEC = 10

export interface ParsedTopic {
  pointId: string
  kind: TopicKind
  /** Command name of contract v0.1, only for `cmd_req` and `cmd_res`. Not set for `evidence.fetch`. */
  name?: CommandName
  /** Any command name, including `evidence.fetch`. Set for every `cmd_req` and `cmd_res`. */
  command?: AnyCommandName
}

function assertPointId(pointId: string): void {
  if (!POINT_ID.test(pointId)) throw new RangeError('Invalid point id')
}

function assertCommandName(name: string): asserts name is AnyCommandName {
  if (!(ALL_COMMAND_NAMES as readonly string[]).includes(name)) throw new RangeError('Invalid command name')
}

/** Build the concrete topic of a kind. Throws on an invalid id or name (programming error). */
export function buildTopic(pointId: string, kind: TopicKind, name?: AnyCommandName): string {
  assertPointId(pointId)
  const spec = TOPIC_SPECS[kind]
  let topic = spec.pattern.replace('{pointId}', pointId)
  if (kind === 'cmd_req' || kind === 'cmd_res') {
    if (name === undefined) throw new RangeError('Command topics need a name')
    assertCommandName(name)
    topic = topic.replace('{name}', name)
  } else if (name !== undefined) {
    throw new RangeError('Only command topics take a name')
  }
  return topic
}

const SUFFIX_KINDS: Record<string, TopicKind> = {
  'state': 'state',
  'inventory': 'inventory',
  'obs': 'obs',
  'evt/finding': 'finding',
  'evt/evidence': 'evidence',
  'evt/health': 'health',
  'tel': 'tel',
  'cfg/zones': 'cfg_zones',
  'cfg/rules': 'cfg_rules',
  'cfg/ack': 'cfg_ack',
  'cfg/release': 'cfg_release',
  'evt/update': 'update',
}

/** Parse a concrete topic. Returns `null` for anything else, including wildcards. Never throws. */
export function parseTopic(topic: string): ParsedTopic | null {
  if (typeof topic !== 'string' || topic.length > 128) return null
  const parts = topic.split('/')
  if (parts[0] !== 'gchub' || parts[1] !== `v${CONTRACT_VERSION}`) return null
  const pointId = parts[2]
  if (pointId === undefined || !POINT_ID.test(pointId)) return null
  const rest = parts.slice(3)
  if (rest.length === 3 && rest[0] === 'cmd') {
    const name = rest[1] as string
    const leaf = rest[2]
    if (!(ALL_COMMAND_NAMES as readonly string[]).includes(name)) return null
    if (leaf !== 'req' && leaf !== 'res') return null
    const kind = leaf === 'req' ? 'cmd_req' : 'cmd_res'
    const command = name as AnyCommandName
    return (COMMAND_NAMES as readonly string[]).includes(name)
      ? { pointId, kind, name: name as CommandName, command }
      : { pointId, kind, command }
  }
  const suffix = rest.join('/')
  if (!Object.hasOwn(SUFFIX_KINDS, suffix)) return null
  return { pointId, kind: SUFFIX_KINDS[suffix] as TopicKind }
}

/** Expected CloudEvents `source` for a message on this topic (anti-spoofing check). */
export function expectedSource(topic: ParsedTopic): string {
  return TOPIC_SPECS[topic.kind].direction === 'edge_to_cloud'
    ? `gchub/edge/${topic.pointId}`
    : 'gchub/cloud'
}

/** Subscription filters of the cloud client (the ingestion service). */
export function cloudSubscriptionFilters(): string[] {
  const kinds: TopicKind[] = ['state', 'inventory', 'obs', 'finding', 'evidence', 'health', 'tel', 'cmd_res', 'cfg_ack', 'update']
  return kinds.map(kind => TOPIC_SPECS[kind].pattern
    .replace('{pointId}', '+')
    .replace('{name}', '+'))
}

/** Subscription filters of the edge client of one point. */
export function edgeSubscriptionFilters(pointId: string): string[] {
  assertPointId(pointId)
  const kinds: TopicKind[] = ['cmd_req', 'cfg_zones', 'cfg_rules', 'cfg_release']
  return kinds.map(kind => TOPIC_SPECS[kind].pattern
    .replace('{pointId}', pointId)
    .replace('{name}', '+'))
}

/** Publish filters of the edge client of one point (for broker ACL tests). */
export function edgePublishFilters(pointId: string): string[] {
  assertPointId(pointId)
  const kinds: TopicKind[] = ['state', 'inventory', 'obs', 'finding', 'evidence', 'health', 'tel', 'cmd_res', 'cfg_ack', 'update']
  return kinds.map(kind => TOPIC_SPECS[kind].pattern
    .replace('{pointId}', pointId)
    .replace('{name}', '+'))
}

/** ACL rule: an edge may publish only on its own point, in the edge to cloud direction. */
export function edgeMayPublish(pointId: string, topic: string): boolean {
  const parsed = parseTopic(topic)
  return parsed !== null
    && parsed.pointId === pointId
    && TOPIC_SPECS[parsed.kind].direction === 'edge_to_cloud'
}

/** ACL rule: an edge may subscribe only to the exact filters of its own point. */
export function edgeMaySubscribe(pointId: string, filter: string): boolean {
  return POINT_ID.test(pointId) && edgeSubscriptionFilters(pointId).includes(filter)
}
