// Generated tests of the rows of `handlers.cases.ts` with index modulo 3 = 1 (ADR 0014). handlers.spec.ts checks that the table matches the handlers.
import { HANDLER_CASES } from './handlers.cases'
import { describeHandlerRows, useHandlerSuite } from './handlers.shared'

useHandlerSuite()

describeHandlerRows(HANDLER_CASES.filter((_, i) => i % 3 === 1))
