/** Major version of the I2 contract. A breaking change bumps it and needs an ADR. */
export const CONTRACT_VERSION = 1

/** Prefix of every MQTT topic: `gchub/v1`. */
export const TOPIC_PREFIX = `gchub/v${CONTRACT_VERSION}`
