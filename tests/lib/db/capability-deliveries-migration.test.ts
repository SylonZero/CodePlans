// Upgrading a workspace that already has capabilities: each keeps its text,
// tombstone and pinned spec version, and its receipt becomes one delivery.
import { afterAll, describe, expect, it } from 'vitest'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { PGlite } from '@electric-sql/pglite'
import { drizzle as sqliteDrizzle } from 'drizzle-orm/libsql'
import { migrate as sqliteMigrate } from 'drizzle-orm/libsql/migrator'
import { drizzle as pgDrizzle } from 'drizzle-orm/pglite'
import { migrate as pgMigrate } from 'drizzle-orm/pglite/migrator'

const work = mkdtempSync(path.join(tmpdir(), 'capability-migration-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

/** The migrations as they were before the given one. */
function migrationsBefore(dialect: 'sqlite' | 'postgres', tag: string) {
  const folder = path.join(work, `before-${dialect}`)
  cpSync(path.join(process.cwd(), 'lib/db/migrations', dialect), folder, { recursive: true })
  const file = path.join(folder, 'meta/_journal.json')
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { tag: string }[] }
  const at = journal.entries.findIndex((e) => e.tag === tag)
  expect(at).toBeGreaterThan(0)
  writeFileSync(file, JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }))
  return folder
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [user, product, asset, spec, plan, item, full, orphan, manual] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id)

function fixtures(now: string) {
  return [
    `INSERT INTO users (id, email, name, created_at) VALUES ('${user}', 'a@test.local', 'Alice', ${now})`,
    `INSERT INTO products (id, name, slug, creator_id, created_at, updated_at) VALUES ('${product}', 'P', 'p', '${user}', ${now}, ${now})`,
    `INSERT INTO assets (id, product_id, name, type, created_at, updated_at) VALUES ('${asset}', '${product}', 'API', 'service', ${now}, ${now})`,
    `INSERT INTO specs (id, product_id, title, body, spec_type, version, created_at, updated_at) VALUES ('${spec}', '${product}', 'S', 'b', 'contract', 4, ${now}, ${now})`,
    `INSERT INTO code_plans (id, title, description, product_id, type, status, creator_id, created_at, updated_at) VALUES ('${plan}', 'Export', '', '${product}', 'feature', 'completed', '${user}', ${now}, ${now})`,
    `INSERT INTO work_items (id, product_id, asset_id, title, type, status, created_at, updated_at) VALUES ('${item}', '${product}', '${asset}', 'Bulk export', 'feature', 'resolved', ${now}, ${now})`,
    // A complete receipt, since renamed; a tombstone whose item was deleted; an entry with no origin at all.
    `INSERT INTO asset_capabilities (id, asset_id, title, description, status, origin_work_item_id, origin_code_plan_id, source_spec_id, source_spec_version, origin_summary, created_by_id, created_by_kind, created_at, updated_at) VALUES ('${full}', '${asset}', 'Exports data in bulk', 'CSV + JSON', 'active', '${item}', '${plan}', '${spec}', 2, 'WI: Bulk export · Plan: Export', '${user}', 'agent', ${now}, ${now})`,
    `INSERT INTO asset_capabilities (id, asset_id, title, description, status, removed_at, origin_summary, created_at, updated_at) VALUES ('${orphan}', '${asset}', 'Fax gateway', '**Removed:** nobody faxes', 'removed', ${now}, 'WI: Fax gateway', ${now}, ${now})`,
    `INSERT INTO asset_capabilities (id, asset_id, title, status, source, created_at, updated_at) VALUES ('${manual}', '${asset}', 'Found in code', 'active', 'reconciled', ${now}, ${now})`,
  ]
}

type Row = Record<string, unknown>

async function check(run: (sql: string) => Promise<Row[]>, now: string, upgrade: () => Promise<void>) {
  for (const statement of fixtures(now)) await run(statement)
  const capabilities = () => run('SELECT * FROM asset_capabilities ORDER BY id')
  const before = await capabilities()
  await upgrade()
  // Later migrations add columns, with defaults that change nothing here.
  expect(await capabilities()).toEqual(before.map((row) => ({ ...row, revision: 1, verified_commit: null })))
  const deliveries = await run('SELECT * FROM asset_capability_deliveries ORDER BY capability_id')
  expect(deliveries).toMatchObject([
    { capability_id: full, kind: 'introduced', summary: 'Bulk export', work_item_id: item, code_plan_id: plan, spec_id: spec, spec_version: 2,
      origin_summary: 'WI: Bulk export · Plan: Export', created_by_id: user, created_by_kind: 'agent', created_at: before[0].created_at },
    { capability_id: orphan, kind: 'introduced', summary: 'Fax gateway', work_item_id: null, origin_summary: 'WI: Fax gateway' },
  ])
}

describe('0041/0042_capability_deliveries', () => {
  it('turns receipts into deliveries on SQLite', async () => {
    const client = createClient({ url: `file:${path.join(work, 'upgrade.db')}` })
    const db = sqliteDrizzle(client)
    await sqliteMigrate(db, { migrationsFolder: migrationsBefore('sqlite', '0041_capability_deliveries') })
    await check(async (sql) => (await client.execute(sql)).rows.map((r) => ({ ...r })), '1790000000',
      () => sqliteMigrate(db, { migrationsFolder: 'lib/db/migrations/sqlite' }))
    client.close()
  })

  it('turns receipts into deliveries on Postgres', async () => {
    const client = new PGlite()
    const db = pgDrizzle(client)
    await pgMigrate(db, { migrationsFolder: migrationsBefore('postgres', '0042_capability_deliveries') })
    await check(async (sql) => (await client.query<Row>(sql)).rows, "'2026-09-01T00:00:00Z'",
      () => pgMigrate(db, { migrationsFolder: 'lib/db/migrations/postgres' }))
    await client.close()
  }, 60_000)
})
