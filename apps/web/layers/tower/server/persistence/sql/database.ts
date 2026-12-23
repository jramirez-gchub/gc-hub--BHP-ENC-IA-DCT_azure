// Types of the SQL schema for the persistence of the tower layer (server/database/schema.ts).
import type { Insertable as KyselyInsertable } from 'kysely'
import type { Database, TableName } from '~~/server/database/schema'

export type { Database, TableName }
/** What an insert of `table` takes. */
export type Insertable<T extends TableName> = KyselyInsertable<Database[T]>
