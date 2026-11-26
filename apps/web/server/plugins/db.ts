import { closeDb } from '../utils/db'

// Closes the SQL Server pool when Nitro stops. It does not connect at startup (ADR 0025).
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('close', closeDb)
})
