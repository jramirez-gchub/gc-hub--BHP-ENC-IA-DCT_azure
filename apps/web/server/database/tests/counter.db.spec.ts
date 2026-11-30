// tower.counter hands out distinct consecutive numbers inside the transaction of the action (data model 1.5 and 9.3).
import { sql } from 'kysely'
import type { Kysely, Transaction } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../schema'
import { appDb, migrateToLatest, ownerDb, resetData } from './helpers'

const CONCURRENT = 20

let owner: Kysely<Database>
let app: Kysely<Database>

/** The pattern of the data model: UPDATE ... OUTPUT inserted.last_value, inside the transaction of the action. */
async function nextValue(trx: Transaction<Database>, name: string, scopeYear = 0): Promise<number> {
  const row = await trx.updateTable('tower.counter')
    .set({ last_value: sql<string>`last_value + 1` })
    .output('inserted.last_value')
    .where('name', '=', name)
    .where('scope_year', '=', scopeYear)
    .executeTakeFirstOrThrow()
  return Number(row.last_value)
}

beforeAll(async () => {
  owner = ownerDb()
  await migrateToLatest(owner)
  // One connection per transaction, so the 20 transactions really run at the same time.
  app = appDb({ min: 0, max: CONCURRENT })
})

beforeEach(async () => {
  await resetData(owner)
})

afterAll(async () => {
  await app?.destroy()
  await owner?.destroy()
})

describe('tower.counter', () => {
  it(`hands out ${CONCURRENT} distinct consecutive numbers to ${CONCURRENT} concurrent transactions`, async () => {
    const values = await Promise.all(Array.from({ length: CONCURRENT }, () => app.transaction().execute(async (trx) => {
      const value = await nextValue(trx, 'incident')
      // Hold the row lock a little: the other transactions wait for the commit, they do not read the old value.
      await sql`WAITFOR DELAY '00:00:00.020'`.execute(trx)
      return value
    })))
    expect([...values].sort((a, b) => a - b)).toEqual(Array.from({ length: CONCURRENT }, (_, i) => i + 1))
    const row = await app.selectFrom('tower.counter').select('last_value').where('name', '=', 'incident').executeTakeFirstOrThrow()
    expect(row.last_value).toBe(String(CONCURRENT))
  })

  it('leaves no gap when a transaction rolls back', async () => {
    await app.transaction().execute(trx => nextValue(trx, 'incident'))
    await expect(app.transaction().execute(async (trx) => {
      await nextValue(trx, 'incident')
      throw new Error('action failed')
    })).rejects.toThrow('action failed')
    expect(await app.transaction().execute(trx => nextValue(trx, 'incident'))).toBe(2)
  })

  it('starts the export sequence of a new local year at 1', async () => {
    await app.insertInto('tower.counter').values({ name: 'export', scope_year: 2027, last_value: 0 }).execute()
    expect(await app.transaction().execute(trx => nextValue(trx, 'export', 2027))).toBe(1)
    expect(await app.transaction().execute(trx => nextValue(trx, 'export', 2027))).toBe(2)
    expect(await app.transaction().execute(trx => nextValue(trx, 'finding'))).toBe(1)
  })
})
