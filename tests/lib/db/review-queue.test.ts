// get_review_queue: the review side of My Work, ranked across specs and plans.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { db } from '@/lib/db'
import { codePlans, organizationMembers, productSettings, users } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { createSpec, linkSpec } from '@/lib/db/specs'
import { setAssetOwners } from '@/lib/db/mutations'
import { addProductMember } from '@/lib/db/responsibilities'
import { decideReview, requestReview } from '@/lib/db/reviews'
import { getMyWork, getReviewQueue, type ReviewQueueRow } from '@/lib/db/my-work'
import { setProductAgentDecisions } from '@/lib/db/workflow'

const ERIN = 'user-erin-q'

beforeAll(runMigrations)
beforeEach(async () => {
  await seedFixtures()
  const d = db as any
  await d.insert(users).values({ id: ERIN, email: 'erin-q@test.local', name: 'Erin', billingTier: 'free', role: 'editor', organizationId: F.org, featureFlags: {} })
  await d.insert(organizationMembers).values({ id: 'm-erin-q', organizationId: F.org, userId: ERIN, role: 'editor', joinedAt: new Date() })
  // Bob is the API architect and the product's engineering manager; Erin owns the API asset.
  await addProductMember({ productId: F.productShared, userId: F.bob, responsibility: 'architect', area: 'api' }, { id: F.alice })
  await addProductMember({ productId: F.productShared, userId: F.bob, responsibility: 'eng_manager' }, { id: F.alice })
  await setAssetOwners(F.assetApi, [ERIN], { id: F.alice })
})
afterEach(clearTables)

const spec = (title: string, author: string = F.alice) => createSpec({ productId: F.productShared, title, body: `${title} body`, specType: 'api', area: 'api' }, author)

type Summary = Exclude<Awaited<ReturnType<typeof getReviewQueue>>, { items: unknown }>
type Page = Extract<Awaited<ReturnType<typeof getReviewQueue>>, { items: unknown }>
const summary = async (userId: string, productId?: string) => (await getReviewQueue(userId, { productId })) as Summary
/** Every row, a page at a time, as an agent would page through it. */
async function everything(userId: string): Promise<ReviewQueueRow[]> {
  const rows: ReviewQueueRow[] = []
  let cursor: string | undefined
  do {
    const page = (await getReviewQueue(userId, { limit: 25, cursor })) as Page
    rows.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return rows
}

describe('review queue', () => {
  it('returns a summary, never the whole queue, when called with no arguments', async () => {
    for (let i = 0; i < 6; i++) {
      const s = await spec(`Requested ${i}`)
      await requestReview({ subjectType: 'spec', subjectId: s.id, reviewers: [{ userId: F.bob, required: true }] }, { id: F.alice })
    }
    for (let i = 0; i < 3; i++) await spec(`Unrequested ${i}`, ERIN)
    const s = await summary(F.bob)
    expect(s).not.toHaveProperty('items')
    expect(s.next).toHaveLength(5)
    expect(s.total).toBeGreaterThan(5)
    expect(s.sections.reduce((n, x) => n + x.count, 0)).toBe(s.total)
    expect(s.sections.find((x) => x.section === 'requested')!.count).toBe(6)
    expect(s.totals.spec + s.totals.code_plan).toBe(s.total)
    expect(s.lenses).toEqual(['developer', 'architect', 'eng_manager'])
    expect(s.suggestedPass.reduce((n, x) => n + x.count, 0)).toBeLessThanOrEqual(12)
    expect(s.next.every((r) => r.why.length > 0 && r.rank > 0)).toBe(true)
    expect(s.next.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5])
    // Drill-down pages are capped.
    expect(((await getReviewQueue(F.bob, { section: 'requested' })) as Page).items).toHaveLength(5)
    expect(((await getReviewQueue(F.bob, { limit: 25 })) as Page).items.length).toBe(s.total)
  })

  it("queues a draft the person's agent wrote, but not one they wrote themselves", async () => {
    const drafted = await createSpec({ productId: F.productShared, title: 'Drafted by my agent', body: 'b', specType: 'api', area: 'api' }, F.bob, 'agent')
    const own = await spec('Written by me', F.bob)
    const rows = await everything(F.bob)
    expect(rows.find((r) => r.subjectId === drafted.id)).toMatchObject({ section: 'unrequested', canDecide: true })
    expect(rows.find((r) => r.subjectId === own.id)).toBeUndefined()
  })

  it('shows a product admin everything unreviewed in it, even with no responsibility there', async () => {
    const s = await createSpec({ productId: F.productShared, title: 'Nobody owns this area', body: 'b', specType: 'feature', area: 'nowhere' }, ERIN)
    expect((await everything(F.alice)).find((r) => r.subjectId === s.id)).toMatchObject({ section: 'unrequested', reason: 'admin', canDecide: true })
  })

  it("offers a product admin the lens their queue rows carry, even with no responsibility", async () => {
    const s = await createSpec({ productId: F.productShared, title: 'Admin only', body: 'b', specType: 'feature', area: 'nowhere' }, ERIN)
    const sum = await summary(F.alice)
    expect(sum.lenses).toContain('eng_manager')
    expect(sum.defaultLens).toBe('eng_manager')
    const page = (await getReviewQueue(F.alice, { lens: 'eng_manager', limit: 25 })) as Page
    expect(page.items.find((r) => r.subjectId === s.id)).toMatchObject({ reason: 'admin', lenses: ['eng_manager'] })
    for (const row of await everything(F.alice)) for (const l of row.lenses) expect(sum.lenses).toContain(l)
  })

  it('suggests a pass from the top of the ranked queue, by section in rank order', async () => {
    // Reviews expected, so the completed plan is a catch-up item: delivered, which ranks below not-started work.
    await (db as any).insert(productSettings).values({ productId: F.productShared, workflowLevel: 'guided' })
    await (db as any).update(codePlans).set({ status: 'cancelled' }).where(eq(codePlans.id, F.planActive))
    for (let i = 0; i < 3; i++) await spec(`Unrequested ${i}`, ERIN)
    const rows = await everything(F.bob)
    const catchUp = rows.filter((r) => r.section === 'catch_up')
    const unrequested = rows.filter((r) => r.section === 'unrequested')
    expect(catchUp.length).toBeGreaterThan(0)
    // A later section in fixed order holds items ranked above every catch-up item.
    expect(unrequested[0].rank).toBeLessThan(catchUp[0].rank)
    const top = rows.slice(0, 12)
    const expected: { section: string; count: number }[] = []
    for (const r of top) {
      const e = expected.find((x) => x.section === r.section)
      if (e) e.count++
      else expected.push({ section: r.section, count: 1 })
    }
    const { suggestedPass } = await summary(F.bob)
    expect(suggestedPass).toEqual(expected)
    expect(suggestedPass[0].section).toBe('unrequested')
    expect(suggestedPass.findIndex((x) => x.section === 'unrequested')).toBeLessThan(suggestedPass.findIndex((x) => x.section === 'catch_up'))
  })

  it('interleaves specs and plans by rank and bundles a plan with its queued specs, specs first', async () => {
    const created = await spec('New endpoint', ERIN)
    await linkSpec(created.id, 'code_plan', F.planDraft, 'creates', F.alice)
    const rows = await everything(F.bob)
    expect(new Set(rows.map((r) => r.subjectType))).toEqual(new Set(['spec', 'code_plan']))
    const bundle = rows.filter((r) => r.bundleId === `bundle:${F.planDraft}`)
    expect(bundle.map((r) => [r.subjectType, r.subjectId])).toEqual([['spec', created.id], ['code_plan', F.planDraft]])
    expect(bundle[1].rank).toBe(bundle[0].rank + 1)
    // The active plan is in flight with no approval: a catch-up item, ranked on changeability.
    const active = rows.find((r) => r.subjectId === F.planActive)!
    expect(active).toMatchObject({ section: 'catch_up', deliveryState: 'in_flight', key: `code_plan:${F.planActive}`, reason: 'eng_manager' })
    expect(active.why).toContain('work in flight')
    expect(rows.map((r) => r.rank)).toEqual(rows.map((_, i) => i + 1))
  })

  it('puts the last required decision in a gated product first, as blocking', async () => {
    await (db as any).insert(productSettings).values({ productId: F.productShared, workflowLevel: 'gated' })
    const s = await spec('Gated spec')
    await linkSpec(s.id, 'asset', F.assetApi, undefined, F.alice)
    const review = await requestReview({ subjectType: 'spec', subjectId: s.id }, { id: F.alice })
    await decideReview(review.id, 'approved', undefined, { id: ERIN })
    const { next } = await summary(F.bob)
    expect(next[0]).toMatchObject({ key: `review:${review.id}`, section: 'blocking', verb: 'Review', required: true, waitingOn: [], workflowLevel: 'gated' })
    expect(next[0].why.slice(0, 2)).toEqual(['blocks 1 activation or task', 'last required reviewer'])
  })

  it('matches My Work: the same review keys both ways, with section and rank', async () => {
    const asked = await spec('Asked of Bob')
    await requestReview({ subjectType: 'spec', subjectId: asked.id, reviewers: [{ userId: F.bob, required: true }] }, { id: F.alice })
    const watched = await spec('Erin reviews it')
    await requestReview({ subjectType: 'spec', subjectId: watched.id, reviewers: [{ userId: ERIN, required: true }] }, { id: F.alice })
    await spec('Nobody asked yet', ERIN)
    const [work, rows] = await Promise.all([getMyWork(F.bob), everything(F.bob)])
    const workReviews = work.needsYou.filter((i) => i.kind === 'review')
    const byKey = new Map(rows.map((r) => [r.key, r]))
    expect(workReviews.length).toBeGreaterThan(0)
    for (const item of workReviews) {
      expect(byKey.get(item.key)).toMatchObject({ section: item.section, rank: item.rank, verb: item.verb, url: item.url, reason: item.reason })
    }
    // Queue items with an open review are on the page too: in Needs you, or the architect's review queue panel.
    const onPage = new Set([...workReviews.map((i) => i.key), ...work.panels.reviewQueue.map((r) => `review:${r.id}`)])
    for (const row of rows.filter((r) => r.key.startsWith('review:'))) expect(onPage.has(row.key)).toBe(true)
    expect(rows.find((r) => r.title === 'Nobody asked yet')).toMatchObject({ section: 'unrequested', verb: 'Approve', canDecide: true })
  })

  it('reports why an agent cannot decide where the product blocks agent decisions', async () => {
    await setProductAgentDecisions(F.productShared, 'blocked', { id: F.alice })
    await spec('Blocked spec', ERIN)
    const row = (await everything(F.bob)).find((r) => r.title === 'Blocked spec')!
    expect(row).toMatchObject({ canDecide: false, agentDecisions: 'blocked', verb: 'Request review' })
    expect(row.note).toContain('blocks recording review decisions')
  })
})
