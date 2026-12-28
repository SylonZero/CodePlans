// The capability deliveries suite against the Postgres schema, in process on PGlite.
// See close-out.pg.test.ts for how the database is swapped.
import path from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'

// Before any import: the schema barrel picks its dialect from DB_PROVIDER.
vi.hoisted(() => {
  process.env.DB_PROVIDER = 'postgres'
})

vi.mock('@/lib/db/index', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle } = await import('drizzle-orm/pglite')
  const schema = await import('@/lib/db/schema.pg')
  return {
    db: drizzle(new PGlite(), { schema }),
    ReadOnlyDatabaseError: class ReadOnlyDatabaseError extends Error {},
  }
})

import { migrate } from 'drizzle-orm/pglite/migrator'
import { db } from '@/lib/db/index'
import { capabilityDeliveriesSuite } from './capability-deliveries.suite'

beforeAll(async () => {
  await migrate(db as never, { migrationsFolder: path.join(process.cwd(), 'lib/db/migrations/postgres') })
}, 60_000)

it('runs against Postgres', async () => {
  const result = (await db.execute(sql`select version() as v`)) as unknown as { rows: { v: string }[] }
  expect(result.rows[0].v).toContain('PostgreSQL')
})

capabilityDeliveriesSuite('postgres')
