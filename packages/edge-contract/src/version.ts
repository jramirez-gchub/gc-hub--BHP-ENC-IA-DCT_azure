/** Major version of the I2 contract. A breaking change bumps it and needs an ADR. */
export const CONTRACT_VERSION = 2

/** Prefix of every MQTT topic: `gchub/v2`. */
export const TOPIC_PREFIX = `gchub/v${CONTRACT_VERSION}`

/**
 * Revision of the contract, written `major.minor`. The major part is `CONTRACT_VERSION`.
 * Version 2 (ADR 0024) renames the camera `kind` to `role`, replaces the camera ids and moves the topics
 * to `gchub/v2`. It is not compatible with version 1. The topic prefix does not carry the minor part.
 * Revision 2.1 (ADR 0028) adds the edge update (`cfg/release` and `evt/update`) and raises the PTZ zoom limit
 * to 40. It only adds: an edge or a cloud of revision 2.0 stays valid.
 * Revision 2.2 (ADR 0037) adds the command `mlac` and the PTZ action `aim`. It only adds.
 */
export const CONTRACT_REVISION = '2.2'
