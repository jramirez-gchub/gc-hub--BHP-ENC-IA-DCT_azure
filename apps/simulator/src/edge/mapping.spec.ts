import { describe, expect, it } from 'vitest'
import { cameraIdSchema, EVENT_TYPE_IDS, findingSchema } from '@gchub/edge-contract'
import { confidenceFor, CONDITION_MAP, EVENT_TYPE_MAP, SEVERITY_MAP, toContractCameraId } from './mapping.ts'
import { p01Demo, p01 } from '../testing/fixtures.ts'

describe('id mapping', () => {
  it('maps the camera ids of the scenarios to valid contract ids', () => {
    for (const scenario of [p01(), p01Demo()]) {
      for (const camera of scenario.cameras) {
        const id = toContractCameraId(camera.id, 'P-01')
        expect(id).not.toBeNull()
        expect(cameraIdSchema.safeParse(id).success).toBe(true)
      }
    }
    expect(toContractCameraId('p01-ptz1', 'P-01')).toBe('P-01-PTZ-1')
    expect(toContractCameraId('p01-pan1', 'P-01')).toBe('P-01-PAN-1')
    expect(toContractCameraId('p01-pan2', 'P-01')).toBe('P-01-PAN-2')
  })

  it('skips cameras that have no contract form or belong to another point', () => {
    expect(toContractCameraId('cam-extra', 'P-01')).toBeNull()
    expect(toContractCameraId('p01-ptz9', 'P-01')).toBeNull()
    // The TOP camera is gone in contract v2.
    expect(toContractCameraId('p01-top', 'P-01')).toBeNull()
    expect(toContractCameraId('p02-ptz1', 'P-01')).toBeNull()
  })

  it('maps every finding type and severity to the contract values', () => {
    expect(Object.values(EVENT_TYPE_MAP).sort()).toEqual([...EVENT_TYPE_IDS].sort())
    expect(EVENT_TYPE_MAP.sin_casco).toBe('no_helmet')
    expect(EVENT_TYPE_MAP.uso_celular_zona_prohibida).toBe('phone_in_prohibited_zone')
    expect(SEVERITY_MAP).toEqual({ critico: 'critical', no_critico: 'non_critical' })
    expect(CONDITION_MAP).toEqual({ day: 'normal', dusk: 'backlight', dust: 'dust', night: 'night' })
  })

  it('gives a confidence from the visible box height, inside the contract range', () => {
    expect(confidenceFor({ boxes: [{ kind: 'person', bbox: [0, 0, 5, 20] }] })).toBe(0.82)
    expect(confidenceFor({ boxes: [{ kind: 'person', bbox: [0, 0, 5, 400] }] })).toBe(0.95)
    expect(confidenceFor({ boxes: [] })).toBe(0.8)
    expect(findingSchema.shape.confidence.safeParse(confidenceFor({ boxes: [] })).success).toBe(true)
  })

  it('the scenarios give a contract zone id to every zone', () => {
    for (const scenario of [p01(), p01Demo()]) {
      const byId = Object.fromEntries(scenario.zones.map(zone => [zone.id, zone.contractId]))
      expect(byId.excavadora).toBe('Z-P01-EXE')
      expect(byId['cruce-via']).toBe('Z-P01-CRU')
      expect(byId.pasillo).toBe('Z-P01-PAS')
      expect(byId.acceso).toBe('Z-P01-ACC')
      expect(byId.frente).toBe('Z-P01-EXC')
      expect(new Set(Object.values(byId)).size).toBe(scenario.zones.length)
    }
  })
})
