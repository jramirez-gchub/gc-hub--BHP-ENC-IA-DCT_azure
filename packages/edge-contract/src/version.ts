/** Major version of the I2 contract. A breaking change bumps it and needs an ADR. */
export const CONTRACT_VERSION = 1

/** Prefix of every MQTT topic: `gchub/v1`. */
export const TOPIC_PREFIX = `gchub/v${CONTRACT_VERSION}`

/**
 * Revision inside major version 1. v0.2 only adds optional fields, messages and one command, so peers of
 * v0.1 still interoperate and `CONTRACT_VERSION` stays 1. The topic prefix does not carry the revision.
 */
export const CONTRACT_REVISION = '0.2'
