/** Simulated ONVIF devices (Profile T subset): one per world camera, served by one HTTP server. */
export { startOnvifServer, DEVICE_IDENTITY } from './server.ts'
export type { OnvifServerHandle, OnvifServerOptions } from './server.ts'
export { OnvifDevices, DeviceError, BLUR_VISIBILITY_M, MAX_PRESETS } from './devices.ts'
export type { CameraConditions, DeviceOptions } from './devices.ts'
export type { DigestAlgorithm } from './digest.ts'
export { SPACES } from './ptz-map.ts'
export { TOPICS } from './pullpoint.ts'
