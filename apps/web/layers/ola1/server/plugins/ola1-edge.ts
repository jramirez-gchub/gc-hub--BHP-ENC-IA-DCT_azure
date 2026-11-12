// Sim mode (04_contrato_api.md §8): ingestion of the simulated edge over MQTT 5 with mutual TLS.
// Off by default. It runs in every server process: reviewed with server/tests/structure.spec.ts.
import { edgeConfig, edgeEnvironment, edgeStartDecision } from '../edge/config'
import { edgeLog } from '../edge/live'
import { connectMqtt } from '../edge/mqtt'
import { startEdgeIngestion } from '../edge/runtime'
import { ola1Dataset } from '../utils/ola1-mock'

export default defineNitroPlugin((nitroApp) => {
  const config = edgeConfig()
  const decision = edgeStartDecision(config, edgeEnvironment())
  if (!decision.start) {
    // Only the names of the missing settings are logged, never their values.
    if (decision.reason !== 'disabled') edgeLog('edge_ingestion_refused', { reason: decision.reason, settings: decision.missing.join(', ') })
    return
  }
  const running = startEdgeIngestion({ config, connector: connectMqtt, dataset: ola1Dataset })
  nitroApp.hooks.hook('close', async () => {
    await (await running)?.stop()
  })
})
