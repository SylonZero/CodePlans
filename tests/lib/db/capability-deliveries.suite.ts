// Deliveries behind a capability, and the single definition of "delivered".
// Shared by the SQLite run (capability-deliveries.test.ts) and the Postgres run
// (capability-deliveries.pg.test.ts); each test seeds its own workspace.
import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/index'
import { assetCapabilities, assetCapabilityDeliveries, assets, codePlans, organizationMembers, organizations, products, releases, users, workItems } from '@/lib/db/schema'
import {
  attachPlanToRelease, createRelease, deleteRelease, deleteWorkItem, detachPlanFromRelease, graduateWorkItem, linkWorkItemToPlan,
  removeCapability, setAssetOwners, setReleaseAsset, updateRelease, updateWorkItemStatus,
} from '@/lib/db/mutations'
import { getAssetRecord } from '@/lib/db/queries'
import { createSpec, linkSpec, updateSpec } from '@/lib/db/specs'
import { specDeliveries } from '@/lib/db/review-state'
import { getEvidenceGaps } from '@/lib/db/evidence-gaps'
import { getMyWork } from '@/lib/db/my-work'
import { decideReview, requestReview } from '@/lib/db/reviews'
import { getWikiProduct } from '@/lib/db/wiki'

async function seed() {
  const userId = randomUUID(), orgId = randomUUID(), productId = randomUUID(), assetId = randomUUID(), otherAssetId = randomUUID()
  const tag = userId.slice(0, 8)
  const slug = `product-${tag}`
  await db.insert(users).values({ id: userId, email: `${tag}@test.local`, name: 'Alice', role: 'owner', featureFlags: {} })
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${tag}`, ownerId: userId, productLimit: 5 })
  await db.update(users).set({ organizationId: orgId }).where(eq(users.id, userId))
  await db.insert(organizationMembers).values({ organizationId: orgId, userId, role: 'owner', joinedAt: new Date() })
  await db.insert(products).values({ id: productId, name: 'Product', slug, description: '', tags: [], organizationId: orgId, creatorId: userId })
  await db.insert(assets).values([
    { id: assetId, productId, name: 'API', type: 'service' },
    { id: otherAssetId, productId, name: 'Web', type: 'app' },
  ])
  const actor = { id: userId, kind: 'user' as const }
  const plan = async (title: string, status: 'draft' | 'active' | 'completed' | 'cancelled' = 'completed', updatedAt = new Date()) => {
    const id = randomUUID()
    await db.insert(codePlans).values({ id, title, description: '', productId, type: 'feature', status, tags: [], creatorId: userId, updatedAt })
    return id
  }
  const item = async (title: string, planIds: string[] = [], on = assetId) => {
    const id = randomUUID()
    await db.insert(workItems).values({ id, title, productId, assetId: on, type: 'enhancement', status: 'resolved', severity: 'medium', tags: [] })
    for (const planId of planIds) await linkWorkItemToPlan(id, planId, actor)
    return id
  }
  const record = async (workItemId: string, opts: Parameters<typeof graduateWorkItem>[3] = {}) => {
    const result = await graduateWorkItem(workItemId, undefined, actor, opts)
    if ('error' in result) throw new Error(result.error)
    return result
  }
  const spec = (title: string) => createSpec({ productId, title, body: `# ${title}`, specType: 'contract' }, userId)
  const read = async (id = assetId) => (await getAssetRecord(id, userId))!
  return { userId, productId, slug, assetId, otherAssetId, actor, plan, item, record, spec, read }
}

export function capabilityDeliveriesSuite(label: string) {
  describe(`capability deliveries (${label})`, () => {
    it('introduces a capability, then adds an improvement to it', async () => {
      const s = await seed()
      const first = await s.item('Bulk export', [await s.plan('Export')])
      const second = await s.item('Export to Parquet', [await s.plan('Parquet')])

      const introduced = await s.record(first)
      await db.update(assetCapabilities).set({ updatedAt: new Date('2026-01-01') }).where(eq(assetCapabilities.id, introduced.capability.id))
      const improved = await s.record(second, { capabilityId: introduced.capability.id, summary: 'Adds Parquet output' })

      expect(introduced.delivery.kind).toBe('introduced')
      expect(improved.capability.id).toBe(introduced.capability.id)
      expect(improved.capability.updatedAt.getTime()).toBeGreaterThan(Date.parse('2026-01-01'))
      const { capabilities, candidates } = await s.read()
      expect(capabilities).toHaveLength(1)
      expect(capabilities[0]).toMatchObject({ title: 'Bulk export', originWorkItemId: first, originSummary: 'WI: Bulk export · Plan: Export' })
      expect(capabilities[0].deliveries).toMatchObject([
        { kind: 'introduced', summary: 'Bulk export', workItemId: first, codePlanTitle: 'Export' },
        { kind: 'improved', summary: 'Adds Parquet output', workItemId: second, codePlanTitle: 'Parquet' },
      ])
      expect(candidates).toEqual([])
    })

    it('records a work item once, whichever way it is asked again', async () => {
      const s = await seed()
      const a = await s.record(await s.item('A'))
      const itemB = await s.item('B')
      const b = await s.record(itemB)
      const again = await s.record(itemB, { capabilityId: a.capability.id })
      expect(again).toMatchObject({ existed: true, capability: { id: b.capability.id }, delivery: { kind: 'introduced' } })
      expect((await s.read()).capabilities.map((c) => c.deliveries.length)).toEqual([1, 1])
    })

    it('leaves nothing half written when two calls record the same item', async () => {
      const s = await seed()
      const target = await s.record(await s.item('Target'))
      const contested = await s.item('Contested')
      const results = await Promise.all([s.record(contested), s.record(contested, { capabilityId: target.capability.id }), s.record(contested)])
      expect(results.filter((r) => !r.existed)).toHaveLength(1)
      expect(new Set(results.map((r) => r.delivery.id)).size).toBe(1)
      // A capability without a delivery would mean a loser's insert survived.
      expect((await s.read()).capabilities.every((c) => c.deliveries.length > 0)).toBe(true)
    })

    it('only improves an active capability on the same asset', async () => {
      const s = await seed()
      const elsewhere = await s.record(await s.item('On Web', [], s.otherAssetId))
      const removed = await s.record(await s.item('Old way'))
      await removeCapability(removed.capability.id, 'Replaced')
      const item = await s.item('New way')
      for (const capabilityId of [elsewhere.capability.id, removed.capability.id, randomUUID()]) {
        expect(await graduateWorkItem(item, undefined, s.actor, { capabilityId })).toHaveProperty('error')
      }
      expect((await s.read()).candidates.map((c) => c.title)).toEqual(['New way'])
    })

    it('names the plan that delivered the item, not the first one linked', async () => {
      const s = await seed()
      const cancelled = await s.plan('Abandoned attempt', 'cancelled')
      const older = await s.plan('First pass', 'completed', new Date('2026-01-01'))
      const newer = await s.plan('Finished it', 'completed', new Date('2026-02-01'))
      const { delivery } = await s.record(await s.item('Sync', [cancelled, older, newer]))
      expect(delivery.codePlanId).toBe(newer)
      const abandoned = await s.record(await s.item('Never planned through', [cancelled]))
      expect(abandoned.delivery.codePlanId).toBeNull()
    })

    it('shows a release the plan joined after the delivery was recorded', async () => {
      const s = await seed()
      const planId = await s.plan('Export')
      await s.record(await s.item('Bulk export', [planId]))
      const delivery = async () => (await s.read()).capabilities[0].deliveries[0]
      expect((await delivery()).releaseId).toBeUndefined()

      const release = await createRelease({ productId: s.productId, name: 'API v2' }, s.userId)
      await attachPlanToRelease(planId, release.id)
      expect(await delivery()).toMatchObject({ releaseId: release.id, releaseName: 'API v2', releaseStatus: 'planned' })
      await setReleaseAsset(release.id, s.assetId, { version: 'v2.0.0' })
      await updateRelease(release.id, { status: 'shipped' })
      expect(await delivery()).toMatchObject({ releaseStatus: 'shipped', releaseVersion: 'v2.0.0', originSummary: 'WI: Bulk export · Plan: Export · API v2 (v2.0.0)' })
      expect((await s.read()).capabilities[0].originReleaseId).toBe(release.id)

      await detachPlanFromRelease(planId)
      const detached = await delivery()
      expect(detached.releaseId).toBeUndefined()
      expect(detached.originSummary).toBe('WI: Bulk export · Plan: Export')
    })

    it('finishes a receipt on shipping when the text missed the release', async () => {
      const s = await seed()
      const release = await createRelease({ productId: s.productId, name: 'API v2' }, s.userId)
      const planId = await s.plan('Export')
      await s.record(await s.item('Bulk export', [planId]))
      // A receipt from before the text followed the plan: attached with no refresh.
      await db.update(codePlans).set({ releaseId: release.id }).where(eq(codePlans.id, planId))
      await updateRelease(release.id, { status: 'shipped' })
      expect((await s.read()).capabilities[0].originSummary).toBe('WI: Bulk export · Plan: Export · API v2')
    })

    it('keeps the receipt text when the item, plan and release are deleted', async () => {
      const s = await seed()
      const release = await createRelease({ productId: s.productId, name: 'API v2' }, s.userId)
      const planId = await s.plan('Export')
      const itemId = await s.item('Bulk export', [planId])
      await attachPlanToRelease(planId, release.id)
      await s.record(itemId)
      await deleteWorkItem(itemId, s.actor)
      await setReleaseAsset(release.id, s.assetId, { version: 'v2.0.0' })
      await deleteRelease(release.id, s.actor)
      await db.delete(codePlans).where(eq(codePlans.id, planId))
      const [cap] = (await s.read()).capabilities
      expect(cap.deliveries).toMatchObject([{ originSummary: 'WI: Bulk export · Plan: Export · API v2 (v2.0.0)', summary: 'Bulk export' }])
      expect(cap.deliveries[0].workItemId).toBeUndefined()
      expect(cap.deliveries[0].codePlanId).toBeUndefined()
      expect(await db.select().from(releases).where(eq(releases.id, release.id))).toEqual([])
    })

    it('keeps the delivery when the work item is reopened', async () => {
      const s = await seed()
      const itemId = await s.item('Bulk export')
      await s.record(itemId)
      await updateWorkItemStatus(itemId, 'in_progress', s.actor)
      expect((await s.read()).capabilities[0].deliveries).toHaveLength(1)
    })

    it('goes with the capability when that is deleted', async () => {
      const s = await seed()
      const { capability } = await s.record(await s.item('Bulk export'))
      await db.delete(assetCapabilities).where(eq(assetCapabilities.id, capability.id))
      expect(await db.select().from(assetCapabilityDeliveries).where(eq(assetCapabilityDeliveries.capabilityId, capability.id))).toEqual([])
    })

    it('reads nothing from the old origin columns', async () => {
      const s = await seed()
      const planId = await s.plan('Export')
      const spec = await s.spec('Export contract')
      const itemId = await s.item('Bulk export', [planId])
      await linkSpec(spec.id, 'work_item', itemId, undefined, s.userId)
      const { capability } = await s.record(itemId)
      const before = await s.read()
      await db.update(assetCapabilities).set({
        originWorkItemId: null, originCodePlanId: null, originReleaseId: null, sourceSpecId: null, sourceSpecVersion: null, originSummary: '',
      }).where(eq(assetCapabilities.id, capability.id))
      expect(await s.read()).toEqual(before)
      expect((await s.record(itemId)).existed).toBe(true)
      expect((await getWikiProduct(s.slug, s.userId))!.receipts).toMatchObject([{ specId: spec.id, version: 1 }])
    })

    it('gives the review queue and the Record tab the same delivery', async () => {
      const s = await seed()
      const spec = await s.spec('Export contract')
      await linkSpec(spec.id, 'asset', s.assetId, undefined, s.userId)
      const planId = await s.plan('Export')
      await linkSpec(spec.id, 'code_plan', planId, 'creates', s.userId)
      const both = async () => ({
        queue: (await specDeliveries([spec.id])).get(spec.id)!,
        record: (await s.read()).activeSpecs.find((r) => r.specId === spec.id)!,
      })
      // Delivered, with no version recorded yet.
      let now = await both()
      expect(now.record).toMatchObject({ deliveryState: 'delivered', deliveredThroughVersion: null })
      expect(now.queue).toMatchObject({ deliveryState: 'delivered', pinnedVersion: null })

      // The delivering plan isn't linked to the spec; the version still counts.
      const itemId = await s.item('Bulk export', [await s.plan('Unlinked plan')])
      await linkSpec(spec.id, 'work_item', itemId, undefined, s.userId)
      const { capability } = await s.record(itemId)
      await updateSpec(spec.id, { body: 'Version two' }, s.userId)
      const improvement = await s.item('Export to Parquet')
      await linkSpec(spec.id, 'work_item', improvement, undefined, s.userId)
      await s.record(improvement, { capabilityId: capability.id })
      now = await both()
      expect(now.record).toMatchObject({ deliveryState: now.queue.deliveryState, deliveredThroughVersion: 2, currentVersion: 2, status: spec.status })
      expect(now.queue.pinnedVersion).toBe(2)

      // Per asset: nothing on the other one delivered it.
      expect((await specDeliveries([spec.id], s.otherAssetId)).get(spec.id)).toMatchObject({ deliveryState: 'delivered', pinnedVersion: null })
    })

    it('counts a recorded delivery as delivered when no plan is linked to the spec', async () => {
      const s = await seed()
      const spec = await s.spec('Export contract')
      const itemId = await s.item('Bulk export')
      await linkSpec(spec.id, 'work_item', itemId, undefined, s.userId)
      await s.record(itemId)
      expect((await specDeliveries([spec.id])).get(spec.id)).toMatchObject({ deliveryState: 'delivered', pinnedVersion: 1 })
    })

    it('drops an improved item from the gaps and a caught-up capability from stale deliveries', async () => {
      const s = await seed()
      await setAssetOwners(s.assetId, [s.userId], s.actor)
      const spec = await s.spec('Export contract')
      const first = await s.item('Bulk export')
      await linkSpec(spec.id, 'work_item', first, undefined, s.userId)
      const { capability } = await s.record(first)
      await updateSpec(spec.id, { body: 'Version two' }, s.userId)
      const review = await requestReview({ subjectType: 'spec', subjectId: spec.id, reviewers: [{ userId: s.userId }] }, s.actor)
      await decideReview(review.id, 'approved', undefined, s.actor)
      const stale = async () => (await getMyWork(s.userId)).panels.staleDeliveries
      expect(await stale()).toMatchObject([{ capabilityId: capability.id, specId: spec.id, pinned: 1, approved: 2 }])

      const second = await s.item('Export to Parquet')
      await db.update(workItems).set({ updatedAt: new Date('2026-01-01') }).where(eq(workItems.id, second))
      await linkSpec(spec.id, 'work_item', second, undefined, s.userId)
      const ungraduated = async () => (await getEvidenceGaps([s.productId])).filter((g) => g.kind === 'ungraduated_feature').map((g) => g.title)
      expect(await ungraduated()).toEqual(['Export to Parquet'])
      await s.record(second, { capabilityId: capability.id })
      expect(await ungraduated()).toEqual([])
      expect(await stale()).toEqual([])
    })

    it('gives the Wiki every delivery and what each links to', async () => {
      const s = await seed()
      const planId = await s.plan('Export')
      const first = await s.item('Bulk export', [planId])
      const second = await s.item('Export to Parquet', [planId])
      const { capability } = await s.record(first)
      await s.record(second, { capabilityId: capability.id })
      const doc = (await getWikiProduct(s.slug, s.userId))!.documents.find((d) => d.key === `capability:${capability.id}`)!
      expect(doc.deliveries).toMatchObject([{ kind: 'introduced', planTitle: 'Export' }, { kind: 'improved', workItemKey: `work-item:${second}` }])
      expect([...doc.related].sort()).toEqual([`plan:${planId}`, `work-item:${first}`, `work-item:${second}`].sort())
    })

    it('gives the Wiki the owner, kind, progress and delivery its register needs', async () => {
      const s = await seed()
      const planId = await s.plan('Export')
      const spec = await s.spec('Export contract')
      await linkSpec(spec.id, 'code_plan', planId, 'creates', s.userId)
      const itemId = await s.item('Bulk export', [planId])
      const wiki = (await getWikiProduct(s.slug, s.userId))!
      const doc = (key: string) => wiki.documents.find((d) => d.key === key)!
      const [row] = await db.select().from(workItems).where(eq(workItems.id, itemId))
      expect(doc(`work-item:${itemId}`)).toMatchObject({ assetId: s.assetId, work: { type: row.type, severity: row.severity } })
      expect(doc(`plan:${planId}`).tasks).toEqual({ done: expect.any(Number), total: expect.any(Number) })
      expect(doc(`spec:${spec.id}`).delivery).toBe((await specDeliveries([spec.id])).get(spec.id)!.deliveryState)
      expect(wiki.assets.find((a) => a.id === s.assetId)!.archived).toBe(false)
    })
  })
}
