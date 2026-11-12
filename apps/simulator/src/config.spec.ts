import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config.ts'

const TOKEN = 'x'.repeat(32)
const base = { SIM_CONTROL_TOKEN: TOKEN, SIM_RAW_TOKEN: TOKEN }

describe('loadConfig', () => {
  it('uses loopback and safe defaults', () => {
    const config = loadConfig(base)
    expect(config.control).toEqual({ host: '127.0.0.1', port: 8700, token: TOKEN })
    expect(config.raw.host).toBe('127.0.0.1')
    expect(config).toMatchObject({ width: 1280, height: 720, seed: 1, video: true, detector: true })
  })

  it('rejects a missing or short token and never prints a value', () => {
    expect(() => loadConfig({})).toThrow(ConfigError)
    try {
      loadConfig({ ...base, SIM_CONTROL_TOKEN: 'short-secret-value' })
      expect.unreachable()
    }
    catch (error) {
      expect(String(error)).toContain('SIM_CONTROL_TOKEN')
      expect(String(error)).not.toContain('short-secret-value')
    }
  })

  it('rejects invalid numbers', () => {
    expect(() => loadConfig({ ...base, SIM_CONTROL_PORT: '70000' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_WIDTH: '10' })).toThrow(ConfigError)
  })
})
