// Close-out tests, shared by the SQLite run (close-out.test.ts) and the
// Postgres run (close-out.pg.test.ts). Everything goes through the schema
// barrel and uses UUIDs, so the same cases exercise both schemas. Each test
// seeds its own user, product and plans, so no cleanup is needed between them.
import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/index'
import {
  users, organizations, organizationMembers, products, codePlans, tasks, workItems, syncLog,
} from '@/lib/db/schema'
import {
  createWorkItem, linkWorkItemToPlan, createRelease, attachPlanToRelease, updateWorkItemStatus,
} from '@/lib/db/mutations'
import {
  completePlan, shipRelease, getOpenWorkItemsForPlan, getOpenWorkItemsForRelease,
} from '@/lib/db/close-out'
import { getCodePlans, getWorkItems } from '@/lib/db/queries'
import { countWorkItemBuckets } from '@/lib/work-item-buckets'

type PlanStatus = 'draft' | 'active' | 'completed' | 'cancelled'

async function seed() {
  const userId = randomUUID()
  const orgId = randomUUID()
  const productId = randomUUID()
  const tag = userId.slice(0, 8)
  await db.insert(users).values({ id: userId, email: `${tag}@test.local`, name: 'Alice', role: 'owner', featureFlags: {} })
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${tag}`, ownerId: userId, productLimit: 5 })
  await db.update(users).set({ organizationId: orgId }).where(eq(users.id, userId))
  await db.insert(organizationMembers).values({ organizationId: orgId, userId, role: 'owner', joinedAt: new Date() })
  await db.insert(products).values({
    id: productId, name: 'Product', slug: `product-${tag}`, description: '', tags: [], organizationId: orgId, creatorId: userId,
  })
  const actor = { id: userId, kind: 'agent' as const }

  const plan = async (title: string, status: PlanStatus = 'active') => {
    const id = randomUUID()
    await db.insert(codePlans).values({ id, title, description: '', productId, type: 'feature', status, tags: [], creatorId: userId })
    return id
  }
  const task = (codePlanId: string, status: 'not_started' | 'in_progress' | 'done') =>
    db.insert(tasks).values({ codePlanId, title: `Task ${status}`, description: '', status, priority: 'medium', tags: [] })
  const item = async (title: string, planIds: string[], status?: 'planned' | 'in_progress' | 'resolved' | 'wont_do') => {
    const created = await createWorkItem(
      { productId, type: 'bug', title, description: '', severity: 'medium', tags: [] }, userId,
    )
    for (const planId of planIds) await linkWorkItemToPlan(created.id, planId, actor)
    if (status) await updateWorkItemStatus(created.id, status, actor)
    return created.id
  }
  /** An item mirrored from a tracker, which owns its status. */
  const mirroredItem = async (title: string, planIds: string[]) => {
    const id = await item(title, planIds)
    await db.update(workItems).set({ source: 'github' }).where(eq(workItems.id, id))
    return id
  }
  const statusOf = async (id: string) =>
    (await db.query.workItems.findFirst({ where: eq(workItems.id, id) }))!.status

  return { userId, productId, actor, plan, task, item, mirroredItem, statusOf }
}

export function closeOutSuite(label: string) {
  describe(`completePlan (${label})`, () => {
    it('completes the plan and lists linked open items without resolving any', async () => {
      const s = await seed()
      const planId = await s.plan('Plan A')
      const open = await s.item('Open bug', [planId])
      const planned = await s.item('Planned bug', [planId], 'planned')
      const inProgress = await s.item('In progress bug', [planId], 'in_progress')
      await s.item('Resolved bug', [planId], 'resolved')
      await s.item('Dropped bug', [planId], 'wont_do')
      await s.item('Unlinked bug', [])

      const result = await completePlan(planId, {}, s.actor)

      expect(result!.plan.status).toBe('completed')
      expect(result!.resolvedWorkItems).toEqual([])
      expect(result!.skippedWorkItems).toEqual([])
      expect(result!.openLinkedWorkItems.map((i) => i.id).sort()).toEqual([open, planned, inProgress].sort())
      expect(await s.statusOf(open)).toBe('open')
      expect(await s.statusOf(planned)).toBe('planned')
      expect(await s.statusOf(inProgress)).toBe('in_progress')
    })

    it('flags mirrored items and items another open plan still links', async () => {
      const s = await seed()
      const planId = await s.plan('Plan A')
      const otherActive = await s.plan('Plan B')
      const otherDraft = await s.plan('Plan C', 'draft')
      const otherDone = await s.plan('Plan D', 'completed')
      const shared = await s.item('Shared', [planId, otherActive, otherDraft, otherDone])
      const mirrored = await s.mirroredItem('Mirrored', [planId])

      const items = await getOpenWorkItemsForPlan(planId)

      const byId = new Map(items.map((i) => [i.id, i]))
      expect(byId.get(shared)!.mirrored).toBe(false)
      expect(byId.get(shared)!.otherOpenPlans.map((p) => p.id).sort()).toEqual([otherActive, otherDraft].sort())
      expect(byId.get(mirrored)!.mirrored).toBe(true)
      expect(byId.get(mirrored)!.otherOpenPlans).toEqual([])
    })

    it('leaves an item with unfinished tasks open unless it is named', async () => {
      const s = await seed()
      const itemTask = (workItemId: string, status: 'not_started' | 'done') =>
        db.insert(tasks).values({ workItemId, title: `Step ${status}`, status })
      const planId = await s.plan('Plan A')
      const finished = await s.item('Finished', [planId])
      const partial = await s.item('Partial', [planId])
      await itemTask(finished, 'done')
      await itemTask(partial, 'done')
      await itemTask(partial, 'not_started')
      const open = new Map((await getOpenWorkItemsForPlan(planId)).map((i) => [i.id, i.unfinishedTaskCount]))
      expect(open).toEqual(new Map([[finished, 0], [partial, 1]]))

      const result = await completePlan(planId, { resolveLinkedWorkItems: true }, s.actor)
      expect(result!.resolvedWorkItems.map((i) => i.id)).toEqual([finished])
      expect(result!.skippedWorkItems).toEqual([{ id: partial, title: 'Partial', reason: 'unfinished_tasks' }])

      const next = await s.plan('Plan B')
      await linkWorkItemToPlan(partial, next, s.actor)
      const named = await completePlan(next, { resolveLinkedWorkItems: [partial] }, s.actor)
      expect(named!.resolvedWorkItems.map((i) => i.id)).toEqual([partial])
    })

    it('resolveLinkedWorkItems: true resolves the safe items and reports the rest', async () => {
      const s = await seed()
      const planId = await s.plan('Plan A')
      const otherActive = await s.plan('Plan B')
      const own = await s.item('Own', [planId])
      const ownPlanned = await s.item('Own planned', [planId], 'planned')
      const shared = await s.item('Shared', [planId, otherActive])
      const mirrored = await s.mirroredItem('Mirrored', [planId])
      const unlinked = await s.item('Unlinked', [])

      const result = await completePlan(planId, { resolveLinkedWorkItems: true }, s.actor)

      expect(result!.resolvedWorkItems.map((i) => i.id).sort()).toEqual([own, ownPlanned].sort())
      expect(result!.skippedWorkItems).toEqual(expect.arrayContaining([
        { id: shared, title: 'Shared', reason: 'linked_to_other_open_plan' },
        { id: mirrored, title: 'Mirrored', reason: 'mirrored' },
      ]))
      expect(result!.skippedWorkItems).toHaveLength(2)
      expect(result!.openLinkedWorkItems.map((i) => i.id).sort()).toEqual([shared, mirrored].sort())
      expect(await s.statusOf(own)).toBe('resolved')
      expect(await s.statusOf(ownPlanned)).toBe('resolved')
      expect(await s.statusOf(shared)).toBe('open')
      expect(await s.statusOf(mirrored)).toBe('open')
      expect(await s.statusOf(unlinked)).toBe('open')
    })

    it('an id list resolves exactly those items, even ones another plan links', async () => {
      const s = await seed()
      const planId = await s.plan('Plan A')
      const otherActive = await s.plan('Plan B')
      const delivered = await s.item('Delivered', [planId])
      const followUp = await s.item('Follow-up', [planId])
      const shared = await s.item('Shared', [planId, otherActive])
      const mirrored = await s.mirroredItem('Mirrored', [planId])
      const unlinked = await s.item('Unlinked', [])
      const alreadyResolved = await s.item('Already resolved', [planId], 'resolved')

      const result = await completePlan(
        planId, { resolveLinkedWorkItems: [delivered, shared, mirrored, unlinked, alreadyResolved] }, s.actor,
      )

      expect(result!.resolvedWorkItems.map((i) => i.id).sort()).toEqual([delivered, shared].sort())
      expect(result!.skippedWorkItems).toEqual(expect.arrayContaining([
        { id: unlinked, reason: 'not_linked_or_not_open' },
        { id: alreadyResolved, reason: 'not_linked_or_not_open' },
        { id: mirrored, title: 'Mirrored', reason: 'mirrored' },
      ]))
      expect(result!.skippedWorkItems).toHaveLength(3)
      expect(result!.openLinkedWorkItems.map((i) => i.id).sort()).toEqual([followUp, mirrored].sort())
      expect(await s.statusOf(followUp)).toBe('open')
      expect(await s.statusOf(unlinked)).toBe('open')
    })

    it('records who resolved each item in the activity log', async () => {
      const s = await seed()
      const planId = await s.plan('Plan A')
      const own = await s.item('Own', [planId])

      await completePlan(planId, { resolveLinkedWorkItems: true }, s.actor)

      const row = await db.query.workItems.findFirst({ where: eq(workItems.id, own) })
      expect(row!.updatedById).toBe(s.userId)
      expect(row!.updatedByKind).toBe('agent')
      const events = await db.select().from(syncLog).where(eq(syncLog.entityId, own))
      expect(events.some((e) => e.event === 'status_changed' && (e.payload as { status?: string }).status === 'resolved')).toBe(true)
    })

    it('returns null for a plan that does not exist', async () => {
      await seed()
      expect(await completePlan(randomUUID(), { resolveLinkedWorkItems: true })).toBeNull()
    })
  })

  describe(`shipRelease (${label})`, () => {
    async function seedRelease() {
      const s = await seed()
      const planA = await s.plan('Plan A', 'completed')
      const planB = await s.plan('Plan B')
      const outside = await s.plan('Plan outside the release')
      const release = await createRelease({ productId: s.productId, name: 'v1.0.0' }, s.userId)
      await attachPlanToRelease(planA, release.id)
      await attachPlanToRelease(planB, release.id)
      return { ...s, planA, planB, outside, releaseId: release.id }
    }

    it('ships and lists open items across attached plans, once each, without resolving any', async () => {
      const s = await seedRelease()
      const onA = await s.item('On A', [s.planA])
      const onBoth = await s.item('On both', [s.planA, s.planB], 'in_progress')
      await s.item('Resolved', [s.planB], 'resolved')
      await s.item('Outside', [s.outside])

      const result = await shipRelease(s.releaseId, {}, s.actor)

      expect(result!.release.status).toBe('shipped')
      expect(result!.release.shippedAt).toBeInstanceOf(Date)
      expect(result!.resolvedWorkItems).toEqual([])
      expect(result!.openLinkedWorkItems.map((i) => i.id).sort()).toEqual([onA, onBoth].sort())
      // Plan B is still active, but it ships with this release, so it isn't "another" plan.
      expect(result!.openLinkedWorkItems.every((i) => i.otherOpenPlans.length === 0)).toBe(true)
      expect(await s.statusOf(onA)).toBe('open')
      expect(await s.statusOf(onBoth)).toBe('in_progress')
    })

    it('resolveLinkedWorkItems: true leaves items a plan outside the release still links', async () => {
      const s = await seedRelease()
      const onA = await s.item('On A', [s.planA])
      const onBoth = await s.item('On both', [s.planA, s.planB])
      const shared = await s.item('Shared outside', [s.planB, s.outside])
      const mirrored = await s.mirroredItem('Mirrored', [s.planA])

      const result = await shipRelease(s.releaseId, { resolveLinkedWorkItems: true }, s.actor)

      expect(result!.resolvedWorkItems.map((i) => i.id).sort()).toEqual([onA, onBoth].sort())
      expect(result!.skippedWorkItems).toEqual(expect.arrayContaining([
        { id: shared, title: 'Shared outside', reason: 'linked_to_other_open_plan' },
        { id: mirrored, title: 'Mirrored', reason: 'mirrored' },
      ]))
      expect(result!.openLinkedWorkItems.map((i) => i.id).sort()).toEqual([shared, mirrored].sort())
      expect(await s.statusOf(onA)).toBe('resolved')
      expect(await s.statusOf(onBoth)).toBe('resolved')
      expect(await s.statusOf(shared)).toBe('open')
    })

    it('an id list resolves exactly those items', async () => {
      const s = await seedRelease()
      const delivered = await s.item('Delivered', [s.planA])
      const followUp = await s.item('Follow-up', [s.planB])
      const outsideOnly = await s.item('Outside', [s.outside])

      const result = await shipRelease(s.releaseId, { resolveLinkedWorkItems: [delivered, outsideOnly] }, s.actor)

      expect(result!.resolvedWorkItems).toEqual([{ id: delivered, title: 'Delivered' }])
      expect(result!.skippedWorkItems).toEqual([{ id: outsideOnly, reason: 'not_linked_or_not_open' }])
      expect((await getOpenWorkItemsForRelease(s.releaseId)).map((i) => i.id)).toEqual([followUp])
      expect(await s.statusOf(outsideOnly)).toBe('open')
    })

    it('a release with no plans ships with nothing to close out', async () => {
      const s = await seed()
      const release = await createRelease({ productId: s.productId, name: 'empty' }, s.userId)
      const result = await shipRelease(release.id, { resolveLinkedWorkItems: true }, s.actor)
      expect(result!.release.status).toBe('shipped')
      expect(result!.openLinkedWorkItems).toEqual([])
      expect(result!.resolvedWorkItems).toEqual([])
    })

    it('returns null for a release that does not exist', async () => {
      await seed()
      expect(await shipRelease(randomUUID())).toBeNull()
    })
  })

  describe(`stale plans and the open split (${label})`, () => {
    it('marks active plans with every task done, and unfinished plans on a shipped release', async () => {
      const s = await seed()
      const allDone = await s.plan('All done')
      await s.task(allDone, 'done')
      await s.task(allDone, 'done')
      const working = await s.plan('Working')
      await s.task(working, 'done')
      await s.task(working, 'in_progress')
      const noTasks = await s.plan('No tasks')
      const shippedDraft = await s.plan('Shipped draft', 'draft')
      const shippedActive = await s.plan('Shipped active')
      const shippedDone = await s.plan('Shipped done', 'completed')
      const planned = await s.plan('On a planned release')
      const shipped = await createRelease({ productId: s.productId, name: 'v1' }, s.userId)
      const upcoming = await createRelease({ productId: s.productId, name: 'v2' }, s.userId)
      for (const id of [shippedDraft, shippedActive, shippedDone]) await attachPlanToRelease(id, shipped.id)
      await attachPlanToRelease(planned, upcoming.id)
      await shipRelease(shipped.id, {}, s.actor)

      const plans = new Map((await getCodePlans(s.userId)).map((p) => [p.id, p]))

      expect(plans.get(allDone)!.stale).toBe('all_tasks_done')
      expect(plans.get(working)!.stale).toBeUndefined()
      expect(plans.get(noTasks)!.stale).toBeUndefined()
      expect(plans.get(shippedDraft)!.stale).toBe('release_shipped')
      expect(plans.get(shippedActive)!.stale).toBe('release_shipped')
      expect(plans.get(shippedActive)!.releaseName).toBe('v1')
      expect(plans.get(shippedDone)!.stale).toBeUndefined()
      expect(plans.get(planned)!.stale).toBeUndefined()
      expect(plans.get(planned)!.releaseStatus).toBe('planned')
    })

    it('splits open items into active and backlog from their status and linked plans', async () => {
      const s = await seed()
      const active = await s.plan('Active')
      const draft = await s.plan('Draft', 'draft')
      await s.item('No plan', [])
      await s.item('Draft plan only', [draft])
      await s.item('On an active plan', [active])
      await s.item('Planned, no plan', [], 'planned')
      await s.item('In progress', [draft], 'in_progress')
      await s.item('Resolved', [active], 'resolved')
      await s.item('Dropped', [], 'wont_do')

      const counts = countWorkItemBuckets(await getWorkItems(s.userId))

      expect(counts).toEqual({ active: 3, backlog: 2, open: 5 })
    })
  })
}
