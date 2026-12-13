// The review provenance migration and an agent-recorded decision against the
// Postgres schema (PGlite: real Postgres in process). SQLite covers the full
// behaviour in agent-reviews.test.ts; this guards the Postgres columns, the
// review_decisions table, and that deleting a key keeps the copied provenance.
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { beforeAll, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'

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
import { apiKeys, organizationMembers, organizations, products, reviewDecisions, reviewParticipants, users } from '@/lib/db/schema'
import { createSpec } from '@/lib/db/specs'
import { createApiKey } from '@/lib/mcp/auth'
import { approveSpec, getReviewSummary } from '@/lib/db/reviews'
import { setOrgAgentDecisionsDefault, getAgentDecisions } from '@/lib/db/workflow'

beforeAll(async () => {
  await migrate(db as never, { migrationsFolder: path.join(process.cwd(), 'lib/db/migrations/postgres') })
}, 60_000)

it('records an agent approval with its key on Postgres, and keeps it after the key is deleted', async () => {
  const [lead, author, orgId, productId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await db.insert(users).values([
    { id: lead, email: `${lead.slice(0, 8)}@test.local`, name: 'Dana', role: 'owner', featureFlags: {} },
    { id: author, email: `${author.slice(0, 8)}@test.local`, name: 'Sam', role: 'editor', featureFlags: {} },
  ])
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${orgId.slice(0, 8)}`, ownerId: lead, productLimit: 5 })
  await db.insert(organizationMembers).values([
    { organizationId: orgId, userId: lead, role: 'owner', joinedAt: new Date() },
    { organizationId: orgId, userId: author, role: 'editor', joinedAt: new Date() },
  ])
  await db.insert(products).values({ id: productId, name: 'P', slug: `p-${productId.slice(0, 8)}`, description: '', tags: [], organizationId: orgId, creatorId: lead })
  expect(await getAgentDecisions(productId)).toEqual({ value: 'allowed', inherited: true })

  const spec = await createSpec({ productId, title: 'Spec', body: 'Body', specType: 'feature' }, author)
  const key = await createApiKey(lead, 'laptop-claude', 'write')
  const actor = { id: lead, kind: 'agent' as const, key: { id: key.id, name: 'laptop-claude', prefix: key.keyPrefix } }
  const result = await approveSpec({ specId: spec.id, expectedVersion: 1, ratified: true, ratificationNote: 'Agreed at the sync' }, actor, { activate: true })
  expect(result).toMatchObject({ approved: true, activated: true, reviewState: 'approved', error: null })

  await db.delete(apiKeys).where(eq(apiKeys.id, key.id))
  const [p] = await db.select().from(reviewParticipants).where(eq(reviewParticipants.reviewId, result.reviewId!))
  expect(p).toMatchObject({ decidedVia: 'agent', decidedViaKeyId: null, decidedViaKeyName: 'laptop-claude', ratified: true, ratificationNote: 'Agreed at the sync' })
  expect(await db.select().from(reviewDecisions).where(eq(reviewDecisions.reviewId, result.reviewId!))).toEqual([
    expect.objectContaining({ via: 'agent', viaKeyId: null, viaKeyName: 'laptop-claude', ratified: true }),
  ])
  expect((await getReviewSummary('spec', spec.id, lead)).approval).toMatchObject({ agentRecorded: true, ratified: true })

  await setOrgAgentDecisionsDefault(orgId, 'blocked', { id: lead })
  expect(await getAgentDecisions(productId)).toEqual({ value: 'blocked', inherited: true })
})
