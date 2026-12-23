import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { edgeMayPublish, edgeMaySubscribe, edgePublishFilters, edgeSubscriptionFilters } from '@gchub/edge-contract'

const ACL = fileURLToPath(new URL('../../../../infra/sim/mosquitto.acl', import.meta.url))
const lines = readFileSync(ACL, 'utf8').split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))

const patterns = (access: 'read' | 'write'): string[] =>
  lines.filter(line => line.startsWith(`pattern ${access} `)).map(line => line.slice(`pattern ${access} `.length))

describe('broker ACL (infra/sim/mosquitto.acl)', () => {
  it('lets an edge write exactly the topics the contract allows it to publish', () => {
    const filters = patterns('write').map(pattern => pattern.replace('%u', 'P-01')).sort()
    expect(filters).toEqual(edgePublishFilters('P-01').sort())
    for (const filter of filters) {
      expect(edgeMayPublish('P-01', filter.replace('+', 'ptz'))).toBe(true)
      expect(edgeMayPublish('P-02', filter.replace('+', 'ptz'))).toBe(false)
    }
  })

  it('lets an edge read exactly the filters the contract allows it to subscribe to', () => {
    const filters = patterns('read').map(pattern => pattern.replace('%u', 'P-01')).sort()
    expect(filters).toEqual(edgeSubscriptionFilters('P-01').sort())
    for (const filter of filters) expect(edgeMaySubscribe('P-01', filter)).toBe(true)
  })

  it('gives the cloud user read access to the contract and write access to commands and desired configuration only', () => {
    const start = lines.indexOf('user cloud')
    const rules = lines.slice(start + 1).filter(line => line.startsWith('topic '))
    expect(rules).toEqual([
      'topic read gchub/v2/#',
      'topic write gchub/v2/+/cmd/+/req',
      'topic write gchub/v2/+/cfg/zones',
      'topic write gchub/v2/+/cfg/rules',
      'topic write gchub/v2/+/cfg/release',
    ])
  })

  it('has no rule that is open to every user', () => {
    expect(lines.filter(line => line.startsWith('topic ') && lines.indexOf(line) < lines.indexOf('user cloud'))).toEqual([])
  })
})
