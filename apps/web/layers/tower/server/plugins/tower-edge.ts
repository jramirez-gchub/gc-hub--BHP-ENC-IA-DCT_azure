// Live ingestion of the simulated edges (04_contrato_api.md §8, ADR 0020): MQTT 5 with mutual TLS into the store.
// Off by default. With a database (ADR 0025 section 9) it connects to the broker only after the startup loaded the
// store (persistence/startup.ts): an ingest step never runs before or during the seed import and the load, and the
// startup clean-up of the evidence folder sees the loaded findings. After a failure of the database, the ingestion
// reloads the store from the database (`reloadFromDatabase`) before it connects again.
// It runs in every server process: reviewed with server/tests/structure.spec.ts.
import { edgeConfig, edgeEnvironment, edgeStartDecision } from '../edge/config'
import { edgeLog } from '../edge/live'
import { connectMqtt } from '../edge/mqtt'
import type { EdgeIngestion } from '../edge/runtime'
import { startEdgeIngestion } from '../edge/runtime'
import { ensureTowerStartup } from '../persistence/startup'
import { towerStore } from '../store/store'

export default defineNitroPlugin((nitroApp) => {
  const config = edgeConfig()
  const decision = edgeStartDecision(config, edgeEnvironment())
  if (!decision.start) {
    // Only the names of the missing settings are logged, never their values.
    if (decision.reason !== 'disabled') edgeLog('edge_ingestion_refused', { reason: decision.reason, settings: decision.missing.join(', ') })
    return
  }
  const startup = ensureTowerStartup()
  let closed = false
  const running: Promise<EdgeIngestion | null> = (async () => {
    // Without a database there is no load to wait for (the seed loader fills the store in memory).
    if (startup && !(await startup.ready)) return null
    if (closed) return null
    return startEdgeIngestion({
      config,
      connector: connectMqtt,
      dataset: async () => towerStore(),
      ...(startup ? { reloadFromDatabase: startup.reload } : {}),
    })
  })()
  nitroApp.hooks.hook('close', async () => {
    closed = true
    startup?.stop()
    await (await running)?.stop()
  })
})
