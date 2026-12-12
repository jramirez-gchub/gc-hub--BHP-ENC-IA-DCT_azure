import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config.ts'

const TOKEN = 'x'.repeat(32)
const base = { SIM_CONTROL_TOKEN: TOKEN, SIM_RAW_TOKEN: TOKEN }

describe('loadConfig', () => {
  it('uses loopback and safe defaults', () => {
    const config = loadConfig(base)
    expect(config.control).toEqual({ host: '127.0.0.1', port: 8700, token: TOKEN, auth: 'token' })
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

  it('keeps the truth routes off without SIM_TRUTH_TOKEN and rejects a short token or the raw token', () => {
    expect(loadConfig(base).raw.truthToken).toBeNull()
    expect(loadConfig({ ...base, SIM_TRUTH_TOKEN: '' }).raw.truthToken).toBeNull()
    expect(loadConfig({ ...base, SIM_TRUTH_TOKEN: 't'.repeat(32) }).raw.truthToken).toBe('t'.repeat(32))
    expect(() => loadConfig({ ...base, SIM_TRUTH_TOKEN: 'short-secret-value' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_TRUTH_TOKEN: TOKEN })).toThrow(/SIM_TRUTH_TOKEN/)
  })

  it('rejects invalid numbers', () => {
    expect(() => loadConfig({ ...base, SIM_CONTROL_PORT: '70000' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_WIDTH: '10' })).toThrow(ConfigError)
  })

  it('keeps the edge off by default and fills its defaults', () => {
    expect(loadConfig(base).edge).toEqual({
      enabled: false, point: 'P-01', mqttUrl: 'mqtts://mqtt:8883', tlsDir: '/pki/edge', cloudUrl: null, uploadToken: null, cameraMode: 'onvif', cameras: null, relayUrl: null, cameraCredential: null, testIdentityDir: '/pki/test',
    })
  })

  it('reads the site variables (Fase 10) with safe defaults', () => {
    const config = loadConfig({ ...base, SIM_DATA_DIR: '/data' })
    expect(config.scenarioPath).toBe('')
    expect(config.site).toMatchObject({ points: null, activity: 1, seedDir: '/data/seed', seedMaxAgeMin: 0, observationPeriodSec: 300, releaseDir: null })
    expect(config.site?.faenaPath).toMatch(/faena\/faena\.json$/)
    const custom = loadConfig({
      ...base, SIM_POINTS: 'P-02,P-05,P-02', SIM_ACTIVITY: '4', SIM_SEED_DIR: '/seed', SIM_SEED_MAX_AGE_MIN: '60', SIM_OBSERVATION_PERIOD_SEC: '60', SIM_RELEASE_DIR: '/releases', SIM_SCENARIO: '/x/p02.json',
    })
    expect(custom.site).toMatchObject({ points: ['P-02', 'P-05'], activity: 4, seedDir: '/seed', seedMaxAgeMin: 60, observationPeriodSec: 60, releaseDir: '/releases' })
    expect(custom.edge?.point).toBe('P-02')
    expect(custom.scenarioPath).toBe('/x/p02.json')
    expect(loadConfig({ ...base, SIM_ACTIVITY: '0' }).site?.activity).toBe(0)
    expect(() => loadConfig({ ...base, SIM_ACTIVITY: '-1' })).toThrow(/SIM_ACTIVITY/)
    expect(() => loadConfig({ ...base, SIM_ACTIVITY: '21' })).toThrow(/SIM_ACTIVITY/)
    expect(() => loadConfig({ ...base, SIM_POINTS: 'P-1' })).toThrow(/SIM_POINTS/)
    expect(() => loadConfig({ ...base, SIM_POINTS: 'P-01;P-02' })).toThrow(/SIM_POINTS/)
    // The contract needs a period of 1 minute or more.
    expect(() => loadConfig({ ...base, SIM_OBSERVATION_PERIOD_SEC: '30' })).toThrow(/SIM_OBSERVATION_PERIOD_SEC/)
    expect(() => loadConfig({ ...base, SIM_SEED_MAX_AGE_MIN: '99999' })).toThrow(/SIM_SEED_MAX_AGE_MIN/)
  })

  it('reads the relay URL and the camera stream credential, and needs both parts of the credential', () => {
    const pass = 'r'.repeat(32)
    const ok = loadConfig({ ...base, SIM_EDGE_RELAY_URL: 'rtsp://media-relay:8554', SIM_EDGE_RTSP_USER: 'viewer', SIM_EDGE_RTSP_PASS: pass })
    expect(ok.edge).toMatchObject({ relayUrl: 'rtsp://media-relay:8554', cameraCredential: { user: 'viewer', password: pass } })
    expect(() => loadConfig({ ...base, SIM_EDGE_RELAY_URL: 'rtsp://media-relay:8554' })).toThrow(/SIM_EDGE_RTSP_USER/)
    expect(() => loadConfig({ ...base, SIM_EDGE_RTSP_USER: 'viewer' })).toThrow(/SIM_EDGE_RTSP_PASS/)
    // A relay URL with a credential or a path is refused: the token comes from the command, the path is fixed.
    expect(() => loadConfig({ ...base, SIM_EDGE_RELAY_URL: 'rtsp://u:p@media-relay:8554', SIM_EDGE_RTSP_USER: 'viewer', SIM_EDGE_RTSP_PASS: pass })).toThrow(/SIM_EDGE_RELAY_URL/)
    expect(() => loadConfig({ ...base, SIM_EDGE_RELAY_URL: 'rtsp://media-relay:8554/x', SIM_EDGE_RTSP_USER: 'viewer', SIM_EDGE_RTSP_PASS: pass })).toThrow(/SIM_EDGE_RELAY_URL/)
    try {
      loadConfig({ ...base, SIM_EDGE_RTSP_USER: 'viewer', SIM_EDGE_RTSP_PASS: 'short-rtsp-pass' })
      expect.unreachable()
    }
    catch (error) {
      expect(String(error)).not.toContain('short-rtsp-pass')
    }
  })

  it('reads the edge variables, treats empty ones as unset and requires the upload token with a cloud URL', () => {
    const on = { ...base, SIM_EDGE: 'on', SIM_EDGE_CAMERA_MODE: 'world', SIM_EDGE_CLOUD_URL: '', SIM_EDGE_UPLOAD_TOKEN: '' }
    expect(loadConfig(on).edge).toMatchObject({ enabled: true, cloudUrl: null, uploadToken: null })
    const upload = { ...on, SIM_EDGE_CLOUD_URL: 'http://web:3100', SIM_EDGE_UPLOAD_TOKEN: 'u'.repeat(32) }
    expect(loadConfig(upload).edge).toMatchObject({ cloudUrl: 'http://web:3100', uploadToken: 'u'.repeat(32) })
    expect(() => loadConfig({ ...on, SIM_EDGE_CLOUD_URL: 'http://web:3100' })).toThrow(/SIM_EDGE_UPLOAD_TOKEN/)
    expect(() => loadConfig({ ...base, SIM_EDGE_MQTT_URL: 'mqtt://mqtt:1883' })).toThrow(ConfigError)
  })

  it('keeps the ONVIF devices off by default, on loopback, Digest SHA-256 only and without WS-Security', () => {
    expect(loadConfig(base).onvif).toEqual({
      enabled: false, host: '127.0.0.1', port: 8720, username: null, password: null, allowWsse: false, digestAlgorithms: ['SHA-256'], rtspBase: 'rtsp://127.0.0.1:8554',
    })
  })

  it('requires the ONVIF credentials for the devices and for an ONVIF edge, and never prints them', () => {
    const pass = 'p'.repeat(32)
    expect(() => loadConfig({ ...base, SIM_ONVIF: 'on' })).toThrow(/SIM_ONVIF_USER, SIM_ONVIF_PASS/)
    expect(() => loadConfig({ ...base, SIM_EDGE: 'on' })).toThrow(/SIM_ONVIF_PASS/)
    expect(loadConfig({ ...base, SIM_EDGE: 'on', SIM_EDGE_CAMERA_MODE: 'world' }).edge?.cameraMode).toBe('world')
    const on = loadConfig({ ...base, SIM_ONVIF: 'on', SIM_ONVIF_USER: 'edge', SIM_ONVIF_PASS: pass, SIM_ONVIF_DIGEST_MD5: 'on', SIM_ONVIF_ALLOW_WSSE: 'on' })
    expect(on.onvif).toMatchObject({ enabled: true, username: 'edge', password: pass, digestAlgorithms: ['SHA-256', 'MD5'], allowWsse: true })
    try {
      loadConfig({ ...base, SIM_ONVIF: 'on', SIM_ONVIF_USER: 'edge', SIM_ONVIF_PASS: 'short-onvif-pass' })
      expect.unreachable()
    }
    catch (error) {
      expect(String(error)).toContain('SIM_ONVIF_PASS')
      expect(String(error)).not.toContain('short-onvif-pass')
    }
    expect(() => loadConfig({ ...base, SIM_ONVIF_RTSP_BASE: 'rtsp://user:secret@mediamtx:8554' })).toThrow(/SIM_ONVIF_RTSP_BASE/)
  })

  it('reads a static camera registry and rejects credentials, other points and duplicates', () => {
    const ok = loadConfig({ ...base, SIM_EDGE_CAMERAS: 'P-01-PTZ-1=http://cam1:80/onvif/device_service, P-01-PAN-1=http://10.0.0.5:8720/onvif/p01-pan1/device_service' })
    expect(ok.edge?.cameras).toEqual([
      { cameraId: 'P-01-PTZ-1', url: 'http://cam1:80/onvif/device_service' },
      { cameraId: 'P-01-PAN-1', url: 'http://10.0.0.5:8720/onvif/p01-pan1/device_service' },
    ])
    expect(() => loadConfig({ ...base, SIM_EDGE_CAMERAS: 'P-01-PTZ-1=http://user:pw@cam1/onvif/device_service' })).toThrow(/SIM_EDGE_CAMERAS/)
    // Entries of several points are accepted (one group per point, 8 cameras at most each).
    expect(loadConfig({ ...base, SIM_EDGE_CAMERAS: 'P-02-PTZ-1=http://cam1/onvif/device_service,P-01-PAN-1=http://a/x' }).edge?.cameras).toEqual([
      { cameraId: 'P-02-PTZ-1', url: 'http://cam1/onvif/device_service' },
      { cameraId: 'P-01-PAN-1', url: 'http://a/x' },
    ])
    expect(() => loadConfig({ ...base, SIM_EDGE_CAMERAS: 'X-02-PTZ-1=http://cam1/onvif/device_service' })).toThrow(/SIM_EDGE_CAMERAS/)
    expect(() => loadConfig({ ...base, SIM_EDGE_CAMERAS: 'P-01-PAN-1=http://a/x,P-01-PAN-1=http://b/x' })).toThrow(/SIM_EDGE_CAMERAS/)
    expect(() => loadConfig({ ...base, SIM_EDGE_CAMERAS: 'P-01-PAN-1=https://a/x?q=1' })).toThrow(/SIM_EDGE_CAMERAS/)
  })

  it('reads the link controller URL and token (Fase 7), needs both, and accepts only a plain http host', () => {
    expect(loadConfig(base).link).toBeNull()
    const token = 'l'.repeat(32)
    expect(loadConfig({ ...base, SIM_LINK_URL: 'http://link:8474', SIM_LINK_TOKEN: token }).link).toEqual({ url: 'http://link:8474', token })
    expect(() => loadConfig({ ...base, SIM_LINK_URL: 'http://link:8474' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_LINK_URL: 'https://link:8474', SIM_LINK_TOKEN: token })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_LINK_URL: 'http://user:pw@link:8474', SIM_LINK_TOKEN: token })).toThrow(ConfigError)
    expect(() => loadConfig({ ...base, SIM_LINK_URL: 'http://link:8474/x', SIM_LINK_TOKEN: token })).toThrow(ConfigError)
    expect(loadConfig({ ...base, SIM_LINK_URL: '', SIM_LINK_TOKEN: '' }).link).toBeNull()
    try {
      loadConfig({ ...base, SIM_LINK_URL: 'http://link:8474', SIM_LINK_TOKEN: 'short' })
      expect.unreachable()
    }
    catch (error) {
      expect(String(error)).not.toContain('short')
    }
  })
})

describe('control auth mode', () => {
  it('needs the token by default and accepts the local mode without token', () => {
    const base = { SIM_CONTROL_TOKEN: 'x'.repeat(32), SIM_RAW_TOKEN: 'x'.repeat(32) }
    expect(loadConfig(base).control.auth).toBe('token')
    expect(loadConfig({ ...base, SIM_CONTROL_AUTH: 'off' }).control.auth).toBe('off')
    expect(() => loadConfig({ ...base, SIM_CONTROL_AUTH: 'none' })).toThrow(ConfigError)
  })
})
