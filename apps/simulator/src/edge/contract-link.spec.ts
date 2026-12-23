import { describe, expect, it } from 'vitest'
import { buildTopic, CONTRACT_VERSION, findingSchema, parseTopic } from '@gchub/edge-contract'

describe('workspace link to @gchub/edge-contract', () => {
  it('imports the contract source', () => {
    expect(CONTRACT_VERSION).toBe(2)
    expect(parseTopic(buildTopic('P-01', 'finding'))).toEqual({ pointId: 'P-01', kind: 'finding' })
    expect(findingSchema.safeParse({}).success).toBe(false)
  })
})
