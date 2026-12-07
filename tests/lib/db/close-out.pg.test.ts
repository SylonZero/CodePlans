// The close-out suite against the Postgres schema. PGlite is Postgres compiled
// to WebAssembly, so the real Postgres migrations and enum types run in
// process, with no server. The rest of the suite stays on SQLite; this file
// swaps the database for itself only (vitest isolates each test file).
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
import { closeOutSuite } from './close-out.suite'

beforeAll(async () => {
  await migrate(db as never, { migrationsFolder: path.join(process.cwd(), 'lib/db/migrations/postgres') })
}, 60_000)

// Guards the setup itself: if the mock stopped applying, the suite below would
// pass against SQLite and prove nothing about Postgres.
it('runs against Postgres with the work item status enum', async () => {
  // `db` is typed as postgres-js; PGlite returns its rows under `.rows`.
  const rows = async (query: ReturnType<typeof sql>) =>
    ((await db.execute(query)) as unknown as { rows: Record<string, string>[] }).rows
  expect((await rows(sql`select version() as v`))[0].v).toContain('PostgreSQL')
  const labels = await rows(sql`select unnest(enum_range(null::work_item_status))::text as label`)
  expect(labels.map((r) => r.label)).toEqual(['open', 'planned', 'in_progress', 'resolved', 'wont_do'])
})

closeOutSuite('postgres')
