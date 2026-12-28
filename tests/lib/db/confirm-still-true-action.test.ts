import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'

const session = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', () => ({
  authAdapter: { getUser: async () => ({ id: session.userId }) },
  signIn: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { runMigrations, clearTables, seedFixtures, F } from '../../helpers/db'
import { db } from '@/lib/db'
import { assetCapabilities, recordProposals } from '@/lib/db/schema'
import { proposeRecordChanges } from '@/lib/db/record-proposals'
import { updateCapability } from '@/lib/db/mutations'
import type { RecordChange } from '@/lib/record-changes'
import { confirmStillTrueAction } from '@/app/(dashboard)/actions'

const agent = { id: F.alice, kind: 'agent' as const }
const propose = async (change: RecordChange) => (await proposeRecordChanges({ assetId: F.assetApi }, [change], agent))[0].proposalId!
const capability = async (title: string) => (await db.insert(assetCapabilities).values({ assetId: F.assetApi, title, description: '' }).returning())[0]
const statuses = async () => Object.fromEntries((await db.select().from(recordProposals)).map((p) => [p.id, p.status]))
const check = async (title: string) => {
  const cap = await capability(title)
  return { cap, proposalId: await propose({ kind: 'verify', capabilityId: cap.id, evidence: { commit: 'c9' } }) }
}

beforeAll(runMigrations)
beforeEach(async () => {
  await clearTables()
  await seedFixtures()
  session.userId = F.alice
})

describe('confirmStillTrueAction', () => {
  it('confirms every check it is given', async () => {
    const [a, b] = [await check('Search'), await check('Exports')]
    expect(await confirmStillTrueAction(F.assetApi, [a, b].map((x) => ({ proposalId: x.proposalId, capabilityRevision: 1 })))).toEqual({})
    expect(await statuses()).toEqual({ [a.proposalId]: 'accepted', [b.proposalId]: 'accepted' })
    expect((await db.select().from(assetCapabilities)).map((c) => c.verifiedCommit)).toEqual(['c9', 'c9'])
  })

  it('leaves out one whose text changed after the page was read, and says so', async () => {
    const [a, b] = [await check('Search'), await check('Exports')]
    await updateCapability(b.cap.id, { description: 'Edited' }, { id: F.alice, kind: 'user' })
    expect(await confirmStillTrueAction(F.assetApi, [a, b].map((x) => ({ proposalId: x.proposalId, capabilityRevision: 1 }))))
      .toEqual({ error: expect.stringContaining('1 of 2') })
    expect(await statuses()).toEqual({ [a.proposalId]: 'accepted', [b.proposalId]: 'pending' })
  })

  it('accepts only checks on this asset, not other kinds of change', async () => {
    const { cap } = await check('Search')
    const removal = await propose({ kind: 'remove', capabilityId: cap.id, summary: 'Gone' })
    expect(await confirmStillTrueAction(F.assetApi, [{ proposalId: removal }, { proposalId: 'elsewhere' }])).toEqual({ error: expect.stringContaining('2 of 2') })
    expect((await statuses())[removal]).toBe('pending')
    expect((await db.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, cap.id) }))!.status).toBe('active')
  })

  it('rejects someone without access', async () => {
    const a = await check('Search')
    session.userId = F.carol
    await expect(confirmStillTrueAction(F.assetApi, [{ proposalId: a.proposalId }])).rejects.toThrow()
    expect(await statuses()).toEqual({ [a.proposalId]: 'pending' })
  })
})
