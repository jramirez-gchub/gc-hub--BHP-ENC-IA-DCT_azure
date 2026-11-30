import { describe, expect, it } from 'vitest'
import * as t from './topics.ts'

describe('topics', () => {
  it('round-trips every kind', () => {
    for (const kind of t.TOPIC_KINDS) {
      const name = kind === 'cmd_req' || kind === 'cmd_res' ? 'live.start' : undefined
      const topic = t.buildTopic('P-07', kind, name)
      const parsed = t.parseTopic(topic)
      expect(parsed).toEqual(name === undefined ? { pointId: 'P-07', kind } : { pointId: 'P-07', kind, name, command: name })
    }
  })

  it('builds the documented topics', () => {
    expect(t.buildTopic('P-01', 'state')).toBe('gchub/v2/P-01/state')
    expect(t.buildTopic('P-01', 'finding')).toBe('gchub/v2/P-01/evt/finding')
    expect(t.buildTopic('P-01', 'cmd_req', 'ptz')).toBe('gchub/v2/P-01/cmd/ptz/req')
    expect(t.buildTopic('P-01', 'cfg_ack')).toBe('gchub/v2/P-01/cfg/ack')
  })

  it('builds and parses the v0.2 topics', () => {
    expect(t.buildTopic('P-01', 'inventory')).toBe('gchub/v2/P-01/inventory')
    expect(t.buildTopic('P-01', 'obs')).toBe('gchub/v2/P-01/obs')
    expect(t.parseTopic('gchub/v2/P-01/inventory')).toEqual({ pointId: 'P-01', kind: 'inventory' })
    expect(t.parseTopic('gchub/v2/P-01/obs')).toEqual({ pointId: 'P-01', kind: 'obs' })
    expect(t.TOPIC_SPECS.inventory).toMatchObject({ qos: 1, retain: true, direction: 'edge_to_cloud' })
    expect(t.TOPIC_SPECS.obs).toMatchObject({ qos: 1, retain: false, direction: 'edge_to_cloud' })
  })

  it('handles evidence.fetch without changing the v0.1 command type', () => {
    expect(t.COMMAND_NAMES).not.toContain('evidence.fetch')
    expect(t.ALL_COMMAND_NAMES).toContain('evidence.fetch')
    expect(t.buildTopic('P-01', 'cmd_req', 'evidence.fetch')).toBe('gchub/v2/P-01/cmd/evidence.fetch/req')
    expect(t.parseTopic('gchub/v2/P-01/cmd/evidence.fetch/res')).toEqual({ pointId: 'P-01', kind: 'cmd_res', command: 'evidence.fetch' })
  })

  it('returns null for invalid topics and wildcards', () => {
    for (const topic of [
      '', 'gchub/v1/P-01/state', 'gchub/v2/P-1/state', 'gchub/v2/+/state', 'gchub/v2/P-01/#',
      'gchub/v2/P-01/evt/other', 'gchub/v2/P-01/cmd/fly/req', 'gchub/v2/P-01/cmd/ptz/other',
      'gchub/v2/P-01/state/extra', 'gchub/v2/P-01/cmd/ptz', 'x/gchub/v2/P-01/state',
      'gchub/v2/P-01/constructor', 'gchub/v2/P-01/__proto__', 'a'.repeat(200),
    ]) {
      expect(t.parseTopic(topic)).toBeNull()
    }
  })

  it('throws on invalid builder input', () => {
    expect(() => t.buildTopic('P-1', 'state')).toThrow()
    expect(() => t.buildTopic('P-01', 'cmd_req')).toThrow()
    expect(() => t.buildTopic('P-01', 'state', 'ptz')).toThrow()
  })

  it('has QoS and retain flags as in the draft', () => {
    expect(t.TOPIC_SPECS.state).toMatchObject({ qos: 1, retain: true, direction: 'edge_to_cloud' })
    expect(t.TOPIC_SPECS.tel).toMatchObject({ qos: 0, retain: false })
    expect(t.TOPIC_SPECS.cfg_zones).toMatchObject({ qos: 1, retain: true, direction: 'cloud_to_edge' })
    expect(t.TOPIC_SPECS.cmd_req.direction).toBe('cloud_to_edge')
    expect(t.TOPIC_SPECS.cmd_res.direction).toBe('edge_to_cloud')
  })

  it('lists subscription filters', () => {
    expect(t.cloudSubscriptionFilters()).toContain('gchub/v2/+/cmd/+/res')
    expect(t.cloudSubscriptionFilters()).not.toContain('gchub/v2/+/cmd/+/req')
    expect(t.cloudSubscriptionFilters()).toContain('gchub/v2/+/inventory')
    expect(t.cloudSubscriptionFilters()).toContain('gchub/v2/+/obs')
    expect(t.edgePublishFilters('P-02')).toContain('gchub/v2/P-02/inventory')
    expect(t.edgePublishFilters('P-02')).toContain('gchub/v2/P-02/obs')
    expect(t.edgeSubscriptionFilters('P-02')).toEqual([
      'gchub/v2/P-02/cmd/+/req',
      'gchub/v2/P-02/cfg/zones',
      'gchub/v2/P-02/cfg/rules',
      'gchub/v2/P-02/cfg/release',
    ])
  })

  it('has the edge update topics of contract 2.1 (ADR 0028)', () => {
    expect(t.TOPIC_SPECS.cfg_release).toMatchObject({ qos: 1, retain: true, direction: 'cloud_to_edge' })
    expect(t.TOPIC_SPECS.update).toMatchObject({ qos: 1, retain: false, direction: 'edge_to_cloud' })
    expect(t.parseTopic('gchub/v2/P-01/cfg/release')).toEqual({ pointId: 'P-01', kind: 'cfg_release' })
    expect(t.parseTopic('gchub/v2/P-01/evt/update')).toEqual({ pointId: 'P-01', kind: 'update' })
    expect(t.cloudSubscriptionFilters()).toContain('gchub/v2/+/evt/update')
    expect(t.cloudSubscriptionFilters()).not.toContain('gchub/v2/+/cfg/release')
    expect(t.edgePublishFilters('P-01')).toContain('gchub/v2/P-01/evt/update')
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/evt/update')).toBe(true)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/cfg/release')).toBe(false)
  })

  it('applies the edge ACL: own point only, right direction', () => {
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/evt/finding')).toBe(true)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/inventory')).toBe(true)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/obs')).toBe(true)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-02/inventory')).toBe(false)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/cmd/evidence.fetch/req')).toBe(false)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/cmd/evidence.fetch/res')).toBe(true)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-02/evt/finding')).toBe(false)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/cmd/ptz/req')).toBe(false)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/P-01/cfg/zones')).toBe(false)
    expect(t.edgeMayPublish('P-01', 'gchub/v2/+/state')).toBe(false)
    expect(t.edgeMaySubscribe('P-01', 'gchub/v2/P-01/cmd/+/req')).toBe(true)
    expect(t.edgeMaySubscribe('P-01', 'gchub/v2/P-02/cmd/+/req')).toBe(false)
    expect(t.edgeMaySubscribe('P-01', 'gchub/v2/+/cmd/+/req')).toBe(false)
    expect(t.edgeMaySubscribe('P-01', '#')).toBe(false)
    for (const filter of t.edgePublishFilters('P-01')) expect(filter.startsWith('gchub/v2/P-01/')).toBe(true)
  })

  it('gives the expected source of each direction', () => {
    expect(t.expectedSource({ pointId: 'P-03', kind: 'finding' })).toBe('gchub/edge/P-03')
    expect(t.expectedSource({ pointId: 'P-03', kind: 'cmd_req', name: 'ptz' })).toBe('gchub/cloud')
  })
})
