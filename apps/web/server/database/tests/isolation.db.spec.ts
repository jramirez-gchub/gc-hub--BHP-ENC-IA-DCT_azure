// The logins of the test database have no user in the development database `gchub` (infra/mssql/init.sql). A destructive
// test cannot reach `gchub` even if a name guard fails: the server refuses the login of the test logins there.
import { sql } from 'kysely'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../connection'
import { appSettings, ownerSettings, refusal } from './helpers'

const DEV_DATABASE = 'gchub'

describe('logins of gchub_test', () => {
  it('are not the logins of the development database', () => {
    expect(ownerSettings().user).toBe('gchub_test_owner')
    expect(appSettings().user).toBe('gchub_test_app')
  })

  it.each([
    ['owner', ownerSettings],
    ['app', appSettings],
  ])('the test %s login cannot open the database gchub', async (_name, settings) => {
    const db = createDatabase({ ...settings(), database: DEV_DATABASE, pool: { min: 0, max: 1 } })
    try {
      const result = await refusal(sql`SELECT DB_NAME() AS name`.execute(db))
      // 4060: Cannot open database "gchub" requested by the login. The login failed.
      expect(result.message).toMatch(/Cannot open database "gchub" requested by the login|Login failed/)
    }
    finally {
      await db.destroy()
    }
  })

  it('cannot switch to gchub with USE from an open connection', async () => {
    const db = createDatabase({ ...ownerSettings(), pool: { min: 0, max: 1 } })
    try {
      const result = await refusal(sql`USE gchub`.execute(db))
      // 916: The server principal is not able to access the database "gchub" under the current security context.
      expect(result.number).toBe(916)
      const { rows } = await sql<{ name: string }>`SELECT DB_NAME() AS name`.execute(db)
      expect(rows[0]?.name).toBe('gchub_test')
    }
    finally {
      await db.destroy()
    }
  })
})
