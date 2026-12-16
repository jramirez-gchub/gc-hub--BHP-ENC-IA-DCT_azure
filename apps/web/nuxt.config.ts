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
  // NUXT_DEVTOOLS=false turns DevTools off in a shared development server (AKS, ADR 0032). Never on in production.
  devtools: { enabled: !isProd && process.env.NUXT_DEVTOOLS !== 'false' },
  css: ['~/assets/css/main.css'],
  // Loading screen of the SPA zone (/app/**, ssr: false): app/spa-loading-template.html. Markup and style only, no script.
  spaLoadingTemplate: true,
  app: { head: { link: [{ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }] } },
  vite: {
    plugins: [tailwindcss()],
    server: { watch: pollingWatch, allowedHosts: devAllowedHosts },
    // Dev server only: pre-bundle the dependencies of the first /app page. Without this list, Vite finds them at the
    // first visit and reloads the page (the e2e login waited for a page that was reloading).
    optimizeDeps: { include: ['@lucide/vue', '@vueuse/core', 'class-variance-authority', 'cn', 'reka-ui', 'vue-sonner', 'zod'] },
  },
  watchers: { chokidar: pollingWatch ?? {} },
  nitro: { watchOptions: pollingWatch ?? {} },

  shadcn: { prefix: '', componentDir: '@/components/ui' },

  // ADR 0003: the authenticated area is a SPA (no SSR payload, no shared cache).
  routeRules: {
    '/': { redirect: '/app' },
    '/app/**': { ssr: false },
    // Request bodies: server/middleware/00.body-limit.ts rejects a chunked body (411) and a Content-Length over the
    // route limit (413) before anything reads it. These rules are a second limit. The machine routes and WHEP turn off
    // the xssValidator of nuxt-security: it reads the whole body before the handler. Their handlers read the body
    // with a byte counter and validate it (raw file with size and SHA-256, strict Zod schema, SDP schema).
    // Machine endpoint of the edge (sim mode). A clip can be larger than the global body limit.
    // The handler enforces the exact size of the evidence manifest while it streams the body.
    '/api/edge/v1/evidence/**': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 500_000_001, maxUploadFileRequestInBytes: 1 }, xssValidator: false },
    },
    // WHEP offer of the browser (sim mode, ADR 0019): an SDP of at most 32 KiB.
    '/api/tower/cameras/*/live/whep': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 33_000, maxUploadFileRequestInBytes: 1 }, xssValidator: false },
    },
    // Snapshot of the edge (sim mode, ADR 0019): at most 1 MiB, the contract limit of a thumbnail.
    '/api/edge/v1/snapshots/**': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 1_048_577, maxUploadFileRequestInBytes: 1 }, xssValidator: false },
    },
    // Hook of the media relay (sim mode, ADR 0019): a small JSON body, at most 16 KiB.
    '/api/edge/v1/relay/auth': {
      security: { requestSizeLimiter: { maxRequestSizeInBytes: 16_385, maxUploadFileRequestInBytes: 1 }, xssValidator: false },
    },
  },

  // AGENTS.md: no server islands (2026 advisories), no server sourcemaps in production.
  experimental: { componentIslands: false },
  sourcemap: { server: !isProd, client: false },

  runtimeConfig: {
    valkeyUrl: '',
    // SQL Server (ADR 0025). Private: never under `public`. TLS is always on; caFile is the CA of the dev server (empty on Azure SQL).
    database: { host: '', port: 1433, name: '', user: '', password: '', caFile: '' },
    // Comma-separated IPs of reverse proxies allowed to set X-Forwarded-For.
    trustedProxies: '',
    // Requests per minute and client IP of /api (server/utils/rate-limit.ts). Only up, 300 to 5000 (ADR 0031): the
    // browser tests of `make up E2E=1` set 3000 in development. Production keeps 300.
    rateLimit: { api: 300 },
    // allowInsecureLocalIdp: plain HTTP to a local dev IdP. Only `make dev` and the dev .env set it (ADR 0010).
    oidc: { issuer: '', clientId: '', clientSecret: '', redirectUri: '', allowInsecureLocalIdp: false },
    // Torre de Control HSS dashboards (ADR 0020): every datum comes from the simulated world, through the store of the layer.
    // Development sources only: the seed of the simulator (seedDir) and the live ingestion (edge). Without a source
    // the API answers 503. The server refuses to start with seedDir, edge.enabled or mock in production
    // (layers/tower/server/plugins/tower-guard.ts).
    tower: {
      // Folder of the development seed (manifest.json + NDJSON). `make dev` mounts the simulator volume at /seed.
      seedDir: '',
      // At startup the app waits this long for a complete manifest, then starts empty and retries in the background.
      seedWaitSeconds: 60,
      // Folder of the release catalog of the edge update (catalog.json + artifacts, ADR 0028). `make dev` mounts the
      // simulator volume at /releases (read-only). Empty: no catalog, publishing a release answers 503.
      releaseDir: '',
      // Point scope of a user without a stored scope: 'all' or '' (no points, deny by default). Only `make dev` and
      // the dev .env set 'all'. NUXT_TOWER_MOCK_DEFAULT_SCOPE (old name) still works.
      defaultScope: '',
      // Points fed by a real device, not by the simulator (comma separated ids). The UI marks them "Datos reales" and
      // dims the simulated ones next to them. Server side only: a device cannot claim to be real. NUXT_TOWER_REAL_POINT_IDS.
      realPointIds: 'P-11',
      mockDefaultScope: '',
      // Deprecated since ADR 0020: no effect. Kept so the guard still refuses NUXT_TOWER_MOCK=true in production.
      mock: false,
      // Live ingestion of the simulated edges (docs/dashboards/tower/04_contrato_api.md §8): MQTT 5 with mutual TLS.
      // Off by default. Never in production.
      edge: {
        enabled: false,
        // Fixed broker URL (mqtts://). The server never connects to a URL from a request (SSRF).
        mqttUrl: '',
        caFile: '',
        certFile: '',
        keyFile: '',
        // Ed25519 key that signs every command to the edge (Fase 6). Secret file: only its path is configured.
        cmdSigningKeyFile: '',
        // Ed25519 key that signs every release of the edge (cfg/release, ADR 0028). Secret file: only its path.
        releaseSigningKeyFile: '',
        // Folder for the uploaded evidence of live findings.
        evidenceDir: '',
        // Total bytes of the evidence folder (evidence and snapshots). An upload over it answers 507. 10 GB.
        evidenceQuotaBytes: 10_000_000_000,
        // Bytes of the files of evidence.fetch, inside the quota. Least recently used ones leave first. 2 GB.
        evidenceFetchedBytes: 2_000_000_000,
        // Bearer token of PUT /api/edge/v1/evidence. Secret: only from NUXT_TOWER_EDGE_UPLOAD_TOKEN.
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

  hooks: {
    // AGENTS.md 5.6: the JSON error body of the app (status, generic message, correlation id; never a stack or a URL)
    // comes from server/error-handler.ts. It runs before the Nuxt handler, which still renders the error page of a
    // page navigation. Nuxt sets its own handler before this hook.
    'nitro:config'(config) {
      const nuxtHandlers = config.errorHandler ? [config.errorHandler].flat() : []
      config.errorHandler = [fileURLToPath(new URL('./server/error-handler.ts', import.meta.url)), ...nuxtHandlers]
    },
  },
})
