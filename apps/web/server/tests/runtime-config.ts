// Runtime config for the Vitest handler tests. No secrets: tests never reach the IdP or Valkey.
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const testRuntimeConfig = {
  // App secret (NUXT_APP_SECRET): random per test run, never a fixed value. The evidence export derives its key from it.
  appSecret: randomBytes(32).toString('hex'),
  // No database in the handler tests: the specs mock the db utility.
  database: { host: '', port: 1433, name: '', user: '', password: '', caFile: '' },
  public: { appOrigin: 'http://localhost:3100' },
  // Session cookie of nuxt-auth-utils, as in the dev .env (plain HTTP). Tests that seal a session pass their own password.
  session: { name: 'gchub-session', maxAge: 60 * 60 * 8, cookie: { secure: false, sameSite: 'lax' as const, httpOnly: true, path: '/' } },
  tower: {
    // The frozen development seed of the repository (ADR 0020). The tests set the clock to its `now`.
    seedDir: fileURLToPath(new URL('../../../../fixtures/seed', import.meta.url)),
    seedWaitSeconds: 5,
    // Release catalog of the edge update (ADR 0028). Empty: the specs that need it write a catalog to a temp folder.
    releaseDir: '',
    // Test users without a scope in the seed get every point. One test sets '' to check the denial by default.
    defaultScope: 'all',
    mockDefaultScope: '',
    // Deprecated since ADR 0020 (no effect).
    mock: false,
    // The live ingestion is off by default, like in nuxt.config.ts. The edge specs turn it on.
    edge: {
      enabled: false,
      mqttUrl: '',
      caFile: '',
      certFile: '',
      keyFile: '',
      cmdSigningKeyFile: '',
      releaseSigningKeyFile: '',
      evidenceDir: '',
      evidenceQuotaBytes: 10_000_000_000,
      evidenceFetchedBytes: 2_000_000_000,
      uploadToken: '',
      heartbeatSeconds: 30,
      relayWhepUrl: '',
      relayHookSecret: '',
      liveSessionSeconds: 300,
      snapshotSeconds: 30,
    },
  },
}
