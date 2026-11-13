// Live ingestion of the simulated edges (04_contrato_api.md §8, ADR 0020): MQTT 5 with mutual TLS into the store.
// Off by default. It runs in every server process: reviewed with server/tests/structure.spec.ts.
import { edgeConfig, edgeEnvironment, edgeStartDecision } from '../edge/config'
import { edgeLog } from '../edge/live'
import { connectMqtt } from '../edge/mqtt'
import { startEdgeIngestion } from '../edge/runtime'
import { ola1Store } from '../store/store'

export default defineNitroPlugin((nitroApp) => {
  const config = edgeConfig()
  const decision = edgeStartDecision(config, edgeEnvironment())
  if (!decision.start) {
    // Only the names of the missing settings are logged, never their values.
    if (decision.reason !== 'disabled') edgeLog('edge_ingestion_refused', { reason: decision.reason, settings: decision.missing.join(', ') })
    return
  }
  const running = startEdgeIngestion({ config, connector: connectMqtt, dataset: async () => ola1Store() })
  nitroApp.hooks.hook('close', async () => {
    await (await running)?.stop()
  })
})
