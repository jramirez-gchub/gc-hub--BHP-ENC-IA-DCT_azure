/**
 * Replay memory of the simulated edge.
 * The `clock_skew` fault moves the edge wall clock. `verifyCommand` still uses that clock for the freshness checks
 * (`future_dated`, `expired`): a real edge with a wrong clock also judges commands by its own clock, and the fault
 * must show that effect. The replay memory is different. It must not forget a `jti` because the clock jumped, or a
 * command could run twice after the fault stops. This guard purges with a clock that the fault cannot move.
 */
import { ReplayGuard } from '@gchub/edge-contract'

export class UnskewedReplayGuard extends ReplayGuard {
  readonly #now: () => number

  /** `now`: epoch ms of a clock that no fault moves (the host clock). */
  constructor(now: () => number = () => Date.now(), maxEntries?: number) {
    super(maxEntries)
    this.#now = now
  }

  /** The caller passes the skewed edge clock as a third argument. It is ignored on purpose. */
  override check(jti: string, rememberUntilMs: number, callerNowMs: number): 'new' | 'replayed' | 'full' {
    void callerNowMs
    return super.check(jti, rememberUntilMs, this.#now())
  }
}
