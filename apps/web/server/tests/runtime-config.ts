// Runtime config for the Vitest handler tests. No secrets: tests never reach the IdP or Valkey.
import { fileURLToPath } from 'node:url'

export const testRuntimeConfig = {
  public: { appOrigin: 'http://localhost:3100' },
  ola1: {
    mock: true,
    fixturesDir: fileURLToPath(new URL('../../../../fixtures/ola1', import.meta.url)),
    syntheticMediaDir: '',
    // Deny by default: a user that is not in fixtures/ola1/dataset/users.json gets no points.
    mockDefaultScope: '',
    // Sim mode is off by default, like in nuxt.config.ts. The edge specs turn it on.
    edge: {
      enabled: false,
      mqttUrl: '',
      caFile: '',
      certFile: '',
      keyFile: '',
      cmdSigningKeyFile: '',
      evidenceDir: '',
      evidenceQuotaBytes: 10_000_000_000,
      uploadToken: '',
      heartbeatSeconds: 30,
      relayWhepUrl: '',
      relayHookSecret: '',
      liveSessionSeconds: 300,
      snapshotSeconds: 30,
    },
  },
}
