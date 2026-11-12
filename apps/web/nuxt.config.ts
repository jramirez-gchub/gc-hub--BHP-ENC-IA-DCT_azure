import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'

const isProd = process.env.NODE_ENV === 'production'
// `docker compose watch` replaces files in the container. Native file watchers lose the replaced
// file after the first change, so `make dev` turns on polling (ADR 0010). Never used in production.
const devPolling = !isProd && process.env.NUXT_DEV_POLLING === 'true'
const pollingWatch = devPolling ? { usePolling: true, interval: 300 } : undefined
// Vite rejects a request whose Host is not local (DNS rebinding protection). In sim mode the simulated
// edge calls the dev server by its Compose service name, so that name is allowed. Development only.
const devAllowedHosts = isProd
  ? []
  : (process.env.NUXT_DEV_ALLOWED_HOSTS ?? '').split(',').map(host => host.trim()).filter(host => /^[a-z0-9.-]{1,63}$/.test(host))

export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  modules: ['nuxt-security', 'nuxt-auth-utils', 'shadcn-nuxt', '@nuxt/eslint'],
  devtools: { enabled: !isProd },
  css: ['~/assets/css/main.css'],
  vite: { plugins: [tailwindcss()], server: { watch: pollingWatch, allowedHosts: devAllowedHosts } },
  watchers: { chokidar: pollingWatch ?? {} },
  nitro: { watchOptions: pollingWatch ?? {} },

  shadcn: { prefix: '', componentDir: '@/components/ui' },

  // ADR 0003: the authenticated area is a SPA (no SSR payload, no shared cache).
  routeRules: {
    '/': { redirect: '/app' },
    '/app/**': { ssr: false },
    // Machine endpoint of the edge (sim mode). A clip can be larger than the global body limit.
    // The handler enforces the exact size of the evidence manifest while it streams the body.
    '/api/edge/v1/evidence/**': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 500_000_001, maxUploadFileRequestInBytes: 1 } },
    },
    // WHEP offer of the browser (sim mode, ADR 0019): an SDP of at most 32 KiB.
    '/api/ola1/cameras/*/live/whep': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 33_000, maxUploadFileRequestInBytes: 1 } },
    },
    // Snapshot of the edge (sim mode, ADR 0019): at most 1 MiB, the contract limit of a thumbnail.
    '/api/edge/v1/snapshots/**': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 1_048_577, maxUploadFileRequestInBytes: 1 } },
    },
  },

  // AGENTS.md: no server islands (2026 advisories), no server sourcemaps in production.
  experimental: { componentIslands: false },
  sourcemap: { server: !isProd, client: false },

  runtimeConfig: {
    valkeyUrl: '',
    // Comma-separated IPs of reverse proxies allowed to set X-Forwarded-For.
    trustedProxies: '',
    // allowInsecureLocalIdp: plain HTTP to a local dev IdP. Only `make dev` and the dev .env set it (ADR 0010).
    oidc: { issuer: '', clientId: '', clientSecret: '', redirectUri: '', allowInsecureLocalIdp: false },
    // Ola 1 dashboards. mock=true reads fixtures/ola1 (ADR 0011). The server refuses to start
    // with mock=true and NODE_ENV=production (layers/ola1/server/plugins/ola1-guard.ts).
    ola1: {
      mock: false,
      fixturesDir: fileURLToPath(new URL('../../fixtures/ola1', import.meta.url)),
      syntheticMediaDir: '',
      // Point scope for users missing in fixtures/ola1/dataset/users.json. '' = no points (deny by default).
      // Only `make dev` and the dev .env set 'all', so the dev IdP users see every point.
      mockDefaultScope: '',
      // Data mode `sim` (docs/dashboards/ola1/04_contrato_api.md §8): mock data plus live data of a
      // simulated edge over MQTT 5 with mutual TLS. Off by default. It needs mock=true. The server
      // refuses to start with enabled=true and NODE_ENV=production, unless allowInProduction=true.
      edge: {
        enabled: false,
        allowInProduction: false,
        // Fixed broker URL (mqtts://). The server never connects to a URL from a request (SSRF).
        mqttUrl: '',
        caFile: '',
        certFile: '',
        keyFile: '',
        // Ed25519 key that signs every command to the edge (Fase 6). Secret file: only its path is configured.
        cmdSigningKeyFile: '',
        // Folder for the uploaded evidence of live findings.
        evidenceDir: '',
        // Bearer token of PUT /api/edge/v1/evidence. Secret: only from NUXT_OLA1_EDGE_UPLOAD_TOKEN.
        uploadToken: '',
        // Presence: no message for 2 periods sets the point "offline".
        heartbeatSeconds: 30,
        // Live video (ADR 0019): fixed WHEP base URL of the cloud media relay. The server never calls a URL
        // from a request (SSRF). The browser never talks to the relay HTTP API: the app forwards the SDP.
        relayWhepUrl: '',
        // Basic credential of the relay for POST /api/edge/v1/relay/auth. Secret: only from the environment.
        relayHookSecret: '',
        // Live session length in sim mode (20 to 300 s). Only a test config shortens it.
        liveSessionSeconds: 300,
        // Snapshot command per camera and point with link, in seconds (DIF-02). 0 turns it off.
        snapshotSeconds: 30,
      },
    },
    // nuxt-auth-utils session cookie. Override name/secure only for local plain HTTP.
    session: {
      name: '__Host-gchub-session',
      maxAge: 60 * 60 * 8,
      cookie: { secure: true, sameSite: 'lax', httpOnly: true, path: '/' },
    },
    public: { appOrigin: '' },
  },

  security: {
    nonce: true,
    corsHandler: false,
    headers: {
      contentSecurityPolicy: {
        'default-src': ["'self'"],
        'script-src': ["'self'", "'nonce-{{nonce}}'", "'strict-dynamic'"],
        'script-src-attr': ["'none'"],
        // Vue and Reka UI set style attributes; scripts stay strict.
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'],
        'font-src': ["'self'"],
        'connect-src': isProd ? ["'self'"] : ["'self'", 'ws:'],
        'object-src': ["'none'"],
        'base-uri': ["'none'"],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': isProd,
      },
      strictTransportSecurity: isProd
        ? { maxAge: 63072000, includeSubdomains: true, preload: true }
        : false,
      referrerPolicy: 'strict-origin-when-cross-origin',
      crossOriginOpenerPolicy: 'same-origin',
      xFrameOptions: 'DENY',
    },
    requestSizeLimiter: { maxRequestSizeInBytes: 1_000_000, maxUploadFileRequestInBytes: 8_000_000 },
    // Replaced by server/middleware/00.rate-limit.ts (trusted-proxy aware, Valkey-backed).
    rateLimiter: false,
    hidePoweredBy: true,
  },

  typescript: { strict: true },
})
