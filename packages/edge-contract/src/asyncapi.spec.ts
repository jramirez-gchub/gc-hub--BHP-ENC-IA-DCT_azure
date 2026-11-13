import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MESSAGE_TYPES } from './envelope.ts'
import { CONDITIONS, EVENT_TYPE_IDS, INCIDENT_COMPONENTS, SEVERITIES, ZONE_KINDS } from './ids.ts'
import { ACTIVATIONS, CAMERA_CODES, CAMERA_KINDS, PLAN_FEATURE_KINDS, PLAN_SHAPES } from './inventory.ts'
import { COMMAND_ERROR_CODES, HEALTH_REASONS, LINK_TYPES } from './messages.ts'
import { ALL_COMMAND_NAMES, TOPIC_SPECS } from './topics.ts'

// Plain text check. The package has no YAML parser on purpose.
const yaml = readFileSync(new URL('../asyncapi.yaml', import.meta.url), 'utf8')

describe('asyncapi.yaml', () => {
  it('lists every topic pattern', () => {
    for (const spec of Object.values(TOPIC_SPECS)) expect(yaml).toContain(`address: '${spec.pattern}'`)
  })

  it('lists every command name and message type', () => {
    for (const name of ALL_COMMAND_NAMES) expect(yaml).toContain(name)
    for (const type of Object.values(MESSAGE_TYPES)) expect(yaml).toContain(type)
  })

  it('lists every enum value of the schemas', () => {
    const groups = [EVENT_TYPE_IDS, SEVERITIES, CONDITIONS, ZONE_KINDS, HEALTH_REASONS, COMMAND_ERROR_CODES, LINK_TYPES, ACTIVATIONS, CAMERA_CODES, CAMERA_KINDS, PLAN_FEATURE_KINDS, PLAN_SHAPES]
    for (const group of groups) for (const value of group) expect(yaml).toContain(value)
    // Incident components are in the app contract, not in I2. This line guards against drift of the import.
    expect(INCIDENT_COMPONENTS).toContain('edge')
  })

  it('declares mutual TLS and the version', () => {
    expect(yaml).toContain('asyncapi: 3.0.0')
    expect(yaml).toContain('type: X509')
  })
})
