import { destroySessionOnClear } from '../utils/session-clear'

/** Every clear of the user session also revokes its server session (see server/utils/session-clear.ts). */
export default defineNitroPlugin(() => {
  sessionHooks.hook('clear', session => destroySessionOnClear(session))
})
