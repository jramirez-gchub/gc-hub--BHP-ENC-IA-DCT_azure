import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadScenes, parseScene, SceneError } from './scene.ts'
import { minimalInput } from '../testing/fixtures.ts'

const DIR = fileURLToPath(new URL('../../media-pack', import.meta.url))
/** Base names that the web app reads from its fixtures (fixtures/ola1). */
const EXPECTED = [
  'V01_dia_cumplimiento_total', 'V02_dia_retiro_casco_y_jockey', 'V03_dia_sin_chaleco', 'V04_ingreso_zona_exclusion_excavadora',
  'V05_cruce_peaton_camino_acarreo', 'V06_atardecer_contraluz', 'V07_noche_torres_iluminacion', 'V08_polvo_en_suspension',
  'V09_ptz_zoom_larga_distancia', 'V10_celular_zona_y_oclusion',
]

describe('shipped scenes of the media pack', () => {
  it('has one valid file per base name of the app fixtures', async () => {
    const scenes = await loadScenes(DIR)
    expect(scenes.map(s => s.base)).toEqual(EXPECTED)
    expect(readdirSync(DIR).filter(n => n.endsWith('.json'))).toHaveLength(EXPECTED.length)
  })

  it('lasts 20 to 30 s and uses a camera of its scenario', async () => {
    for (const scene of await loadScenes(DIR)) {
      expect(scene.seconds, scene.base).toBeGreaterThanOrEqual(20)
      expect(scene.seconds, scene.base).toBeLessThanOrEqual(30)
      expect(scene.scenario.cameras.some(c => c.id === scene.camera), scene.base).toBe(true)
    }
  })

  it('shows only compliant people in V01', async () => {
    const v01 = (await loadScenes(DIR)).find(s => s.base.startsWith('V01_'))
    expect(v01?.scenario.persons.length).toBeGreaterThanOrEqual(3)
    for (const p of v01?.scenario.persons ?? []) expect([p.helmet, p.vest, p.phone]).toEqual([true, true, false])
    expect(v01?.scenario.timeline).toEqual([])
    expect(v01?.scenario.zones).toEqual([])
  })
})

describe('parseScene', () => {
  const base = { base: 'V99_prueba', description: 'x', camera: 'cam', seconds: 2, scenario: { ...minimalInput(), id: 'prueba' } }

  it('accepts a minimal scene', () => {
    expect(parseScene(base).seed).toBe(1)
  })

  it.each([
    ['unknown field', { ...base, extra: 1 }],
    ['bad base name', { ...base, base: '../x' }],
    ['unknown camera', { ...base, camera: 'otra' }],
    ['too long', { ...base, seconds: 61 }],
    ['negative start', { ...base, startSec: -1 }],
  ])('rejects %s', (_name, input) => {
    expect(() => parseScene(input)).toThrow(SceneError)
  })
})
