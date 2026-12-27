// Tasks owned by a work item or a code plan: who shows them, who may touch
// them, and their order. Shared by the SQLite run (task-owner.test.ts) and the
// Postgres run (task-owner.pg.test.ts); each test seeds its own workspace.
import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/index'
import { users, organizations, organizationMembers, products, codePlans, tasks, workItems, syncLog } from '@/lib/db/schema'
import {
  createTask, createWorkItem, planWorkItem, updateTask, deleteCodePlan, deleteTask, deleteWorkItem, linkWorkItemToPlan, moveTask, moveTaskAfter,
  reorderTasks, unlinkWorkItemFromPlan, updateTaskStatus, updateWorkItemStatus,
} from '@/lib/db/mutations'
import { assertCanWrite, canDeleteTask, productIdFor } from '@/lib/db/authz'
import { getAnalytics, getCodePlan, getCodePlans, getDashboardStats, getTasks, getWorkItem } from '@/lib/db/queries'
import { getMyWork } from '@/lib/db/my-work'
import { search } from '@/lib/db/search'
import { setProductWorkflowLevel } from '@/lib/db/workflow'
import type { WorkItemType } from '@/lib/types'

async function seed() {
  const userId = randomUUID()
  const outsiderId = randomUUID()
  const orgId = randomUUID()
  const productId = randomUUID()
  const tag = userId.slice(0, 8)
  await db.insert(users).values([
    { id: userId, email: `${tag}@test.local`, name: 'Alice', role: 'owner', featureFlags: {} },
    { id: outsiderId, email: `${tag}-out@test.local`, name: 'Olga', role: 'viewer', featureFlags: {} },
  ])
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${tag}`, ownerId: userId, productLimit: 5 })
  await db.update(users).set({ organizationId: orgId }).where(eq(users.id, userId))
  await db.insert(organizationMembers).values({ organizationId: orgId, userId, role: 'owner', joinedAt: new Date() })
  await db.insert(products).values({
    id: productId, name: 'Product', slug: `product-${tag}`, description: '', tags: [], organizationId: orgId, creatorId: userId,
  })
  const actor = { id: userId, kind: 'agent' as const }
  const plan = async (title: string, status: 'draft' | 'active' | 'completed' = 'active') => {
    const id = randomUUID()
    await db.insert(codePlans).values({ id, title, description: '', productId, type: 'feature', status, tags: [], creatorId: userId })
    return id
  }
  const item = async (title: string, planIds: string[] = [], type: WorkItemType = 'bug') => {
    const created = await createWorkItem({ productId, type, title, description: '', severity: 'medium', tags: [] }, userId)
    for (const planId of planIds) await linkWorkItemToPlan(created.id, planId, actor)
    return created.id
  }
  const add = async (owner: { codePlanId: string } | { workItemId: string }, ...titles: string[]) => {
    const ids: string[] = []
    for (const title of titles) ids.push((await createTask({ ...owner, title, description: '', priority: 'medium', tags: [] }, actor)).id)
    return ids
  }
  const titles = async (planId: string) => (await getCodePlan(planId, userId))!.tasks.map((t) => t.title)
  return { userId, outsiderId, productId, actor, plan, item, add, titles, tag }
}

export function taskOwnerSuite(label: string) {
  describe(`task ownership (${label})`, () => {
    it('needs exactly one owner', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Item')
      const base = { title: 'T', description: '', priority: 'medium' as const, tags: [] }
      await expect(createTask(base, s.actor)).rejects.toThrow('exactly one')
      await expect(createTask({ ...base, codePlanId: planId, workItemId: itemId }, s.actor)).rejects.toThrow('exactly one')
      // The database holds the rule too.
      await expect(db.insert(tasks).values(base)).rejects.toThrow()
      await expect(db.insert(tasks).values({ ...base, codePlanId: planId, workItemId: itemId })).rejects.toThrow()
    })

    it('plans a work item before any code plan exists', async () => {
      const s = await seed()
      const itemId = await s.item('Item')
      await s.add({ workItemId: itemId }, 'Schema', 'API')

      const found = await getTasks(s.userId)

      expect(found.map((t) => t.title).sort()).toEqual(['API', 'Schema'])
      expect(found[0]).toMatchObject({ codePlanId: null, workItemId: itemId, workItemTitle: 'Item', planId: null, planTitle: null, planStatus: null })
      expect((await getDashboardStats(s.userId)).totalTasks).toBe(2)
    })

    it('shows a plan its own tasks, then each linked item’s in link order', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const first = await s.item('Linked first')
      const second = await s.item('Linked second')
      await s.add({ workItemId: second }, 'B1')
      await s.add({ workItemId: first }, 'Z first', 'A second')
      await s.add({ codePlanId: planId }, 'Prep')
      await linkWorkItemToPlan(first, planId, s.actor)
      await new Promise((r) => setTimeout(r, 1100)) // SQLite stores link times to the second
      await linkWorkItemToPlan(second, planId, s.actor)

      const plan = (await getCodePlan(planId, s.userId))!

      expect(plan.tasks.map((t) => t.title)).toEqual(['Prep', 'Z first', 'A second', 'B1'])
      expect(plan.tasks[0]).toMatchObject({ codePlanId: planId, workItemId: null })
      expect(plan.tasks[1]).toMatchObject({ codePlanId: null, workItemId: first, workItemTitle: 'Linked first' })
      expect(plan.taskCount).toBe(4)
    })

    it('shares one status across every plan the item is in, and leaves the tasks on the item when unlinked', async () => {
      const s = await seed()
      const a = await s.plan('Plan A')
      const b = await s.plan('Plan B')
      const itemId = await s.item('Item', [a, b])
      const [taskId] = await s.add({ workItemId: itemId }, 'Step')
      await updateTaskStatus(taskId, 'done', s.actor)

      const counts = async () => Object.fromEntries((await getCodePlans(s.userId)).map((p) => [p.title, [p.completedTaskCount, p.taskCount]]))
      expect(await counts()).toEqual({ 'Plan A': [1, 1], 'Plan B': [1, 1] })

      await unlinkWorkItemFromPlan(itemId, a, s.actor)
      expect(await counts()).toEqual({ 'Plan A': [0, 0], 'Plan B': [1, 1] })
    })

    it('leaves unfinished tasks of a closed item out of progress', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Dropped', [planId])
      const [done] = await s.add({ workItemId: itemId }, 'Done', 'Abandoned')
      await updateTaskStatus(done, 'done', s.actor)
      await updateWorkItemStatus(itemId, 'wont_do', s.actor)

      const plan = (await getCodePlan(planId, s.userId))!
      expect([plan.completedTaskCount, plan.taskCount, plan.tasks.length]).toEqual([1, 1, 2])
      const [listed] = await getCodePlans(s.userId)
      expect([listed.completedTaskCount, listed.taskCount]).toEqual([1, 1])
    })

    it('deletes a plan’s own tasks with the plan, and an item’s with the item', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Item', [planId])
      await s.add({ codePlanId: planId }, 'Prep')
      await s.add({ workItemId: itemId }, 'Step')

      await deleteCodePlan(planId, s.userId)
      expect((await getTasks(s.userId)).map((t) => t.title)).toEqual(['Step'])
      await deleteWorkItem(itemId, s.actor)
      expect(await getTasks(s.userId)).toEqual([])
    })

    it('takes permissions and the audit trail from the owner’s product', async () => {
      const s = await seed()
      const itemId = await s.item('Item')
      const [taskId] = await s.add({ workItemId: itemId }, 'Step')

      expect(await productIdFor({ taskId })).toBe(s.productId)
      await expect(assertCanWrite(s.userId, { taskId })).resolves.not.toThrow()
      await expect(assertCanWrite(s.outsiderId, { taskId })).rejects.toThrow()
      expect(await canDeleteTask(s.userId, taskId)).toBe(true)
      expect(await canDeleteTask(s.outsiderId, taskId)).toBe(false)
      expect(await getTasks(s.outsiderId)).toEqual([])

      await deleteTask(taskId, s.actor)
      const events = await db.select().from(syncLog).where(eq(syncLog.entityId, taskId))
      expect(events.map((e) => [e.event, e.productId]).sort()).toEqual([['created', s.productId], ['deleted', s.productId]])
    })

    it('finds item tasks in search, My Work and analytics', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Item', [planId], 'tech_debt')
      const loose = await s.item('Loose')
      const [taskId] = await s.add({ workItemId: itemId }, `Rewire ${s.tag}`)
      const [looseId] = await s.add({ workItemId: loose }, 'Not in a plan')
      await db.update(tasks).set({ assigneeId: s.userId }).where(eq(tasks.id, taskId))
      await db.update(tasks).set({ assigneeId: s.userId }).where(eq(tasks.id, looseId))

      const hits = (await search(s.userId, `Rewire ${s.tag}`)).results
      expect(hits).toEqual([expect.objectContaining({ type: 'task', id: taskId, url: `/work-items?item=${itemId}&task=${taskId}`, context: 'Item' })])

      const groups = (await getMyWork(s.userId)).inFlight.taskGroups
      expect(groups.map((g) => [g.planId, g.tasks.map((t) => t.id)])).toEqual([[planId, [taskId]]])

      expect((await getAnalytics(s.userId)).tasksByType.map((t) => t.name).sort()).toEqual(['Bug Fix', 'Refactor'])
    })

    it('sees an item’s tasks through its active plan first', async () => {
      const s = await seed()
      const done = await s.plan('Done', 'completed')
      const active = await s.plan('Active')
      const itemId = await s.item('Item', [done, active])
      await s.add({ workItemId: itemId }, 'Step')
      expect((await getTasks(s.userId))[0].planId).toBe(active)
      expect((await getTasks(s.userId, { planId: done }))[0].planId).toBe(done)
    })
  })

  describe(`task order (${label})`, () => {
    it('adds to the end, after a task, or first', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const [z] = await s.add({ codePlanId: planId }, 'Z', 'A')
      const base = { codePlanId: planId, description: '', priority: 'medium' as const, tags: [] }
      await createTask({ ...base, title: 'M', afterTaskId: z }, s.actor)
      await createTask({ ...base, title: 'Top', afterTaskId: null }, s.actor)
      expect(await s.titles(planId)).toEqual(['Top', 'Z', 'M', 'A'])
    })

    it('keeps the title order existing tasks were shown in when a task joins them', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      await db.insert(tasks).values(['T10', 'T2', 'T1'].map((title) => ({ codePlanId: planId, title })))
      expect(await s.titles(planId)).toEqual(['T1', 'T2', 'T10'])
      await s.add({ codePlanId: planId }, 'Another')
      expect(await s.titles(planId)).toEqual(['T1', 'T2', 'T10', 'Another'])
    })

    it('moves one task without touching the others or their updatedAt', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const [a, b, c] = await s.add({ codePlanId: planId }, 'A', 'B', 'C')
      const old = new Date('2026-01-01T00:00:00Z')
      await db.update(tasks).set({ updatedAt: old }).where(eq(tasks.codePlanId, planId))
      await moveTaskAfter(c, a, s.actor)
      expect(await s.titles(planId)).toEqual(['A', 'C', 'B'])
      await moveTaskAfter(b, null, s.actor)
      expect(await s.titles(planId)).toEqual(['B', 'A', 'C'])
      const rows = await db.select().from(tasks).where(eq(tasks.codePlanId, planId))
      expect(rows.every((r) => r.updatedAt.getTime() === old.getTime())).toBe(true)
    })

    it('takes a whole order, and leaves unlisted tasks after it', async () => {
      const s = await seed()
      const itemId = await s.item('Item')
      const [a, b, c, d] = await s.add({ workItemId: itemId }, 'A', 'B', 'C', 'D')
      expect(await reorderTasks({ workItemId: itemId }, [d, b], s.actor)).toEqual([d, b, a, c])
      const other = await s.item('Other')
      const [foreign] = await s.add({ workItemId: other }, 'Foreign')
      await expect(reorderTasks({ workItemId: itemId }, [a, foreign], s.actor)).rejects.toThrow(foreign)
      await expect(reorderTasks({ workItemId: itemId }, [a, a], s.actor)).rejects.toThrow('more than once')
      await expect(moveTaskAfter(a, foreign, s.actor)).rejects.toThrow('not in the same list')
    })

    it('moves a task between a plan and a work item, to the end', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Item', [planId])
      const [prep] = await s.add({ codePlanId: planId }, 'Prep', 'Setup')
      await s.add({ workItemId: itemId }, 'Step')
      expect(await moveTask(prep, { workItemId: itemId }, s.actor)).toMatchObject({ codePlanId: null, workItemId: itemId })
      expect(await s.titles(planId)).toEqual(['Setup', 'Step', 'Prep'])

      const [mirrored] = await db.insert(tasks).values({ codePlanId: planId, title: 'Mirrored', source: 'github' }).returning()
      await expect(moveTask(mirrored.id, { workItemId: itemId }, s.actor)).rejects.toThrow('stays on its code plan')
    })

    it('does not add the same title twice to one owner', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const itemId = await s.item('Item')
      const [a] = await s.add({ workItemId: itemId }, 'Step')
      const [again] = await s.add({ workItemId: itemId }, 'Step')
      const [onPlan] = await s.add({ codePlanId: planId }, 'Step')
      expect(again).toBe(a)
      expect(onPlan).not.toBe(a)
    })
  })

  describe(`planning a work item (${label})`, () => {
    const step = (title: string) => ({ title, description: '', priority: 'medium' as const, tags: [] })
    const itemOf = async (s: Awaited<ReturnType<typeof seed>>, id: string) => (await getWorkItem(id, s.userId))!

    it('adds the tasks in order, and a longer list fills in the gaps', async () => {
      const s = await seed()
      const itemId = await s.item('Item')
      const titles = async () => (await getTasks(s.userId, { workItemId: itemId })).map((t) => t.title)
      await planWorkItem(itemId, [step('Schema'), step('UI')], s.actor)
      expect(await titles()).toEqual(['Schema', 'UI'])
      await planWorkItem(itemId, [step('Schema'), step('API'), step('UI'), step('Docs')], s.actor)
      expect(await titles()).toEqual(['Schema', 'API', 'UI', 'Docs'])
      expect(await itemOf(s, itemId)).toMatchObject({ taskCount: 4, completedTaskCount: 0 })
    })

    it('counts an open item without tasks as unplanned work of its plan', async () => {
      const s = await seed()
      const planId = await s.plan('Plan')
      const [prep] = await s.add({ codePlanId: planId }, 'Prep')
      await updateTaskStatus(prep, 'done', s.actor)
      const listed = async () => (await getCodePlans(s.userId)).find((p) => p.id === planId)!
      expect(await listed()).toMatchObject({ unplannedWorkItemCount: 0, stale: 'all_tasks_done' })

      const itemId = await s.item('Item', [planId])
      expect(await listed()).toMatchObject({ unplannedWorkItemCount: 1, progress: 100 })
      expect((await listed()).stale).toBeUndefined()
      const detail = (await getCodePlan(planId, s.userId))!
      expect(detail.unplannedWorkItemCount).toBe(1)
      expect(detail.workItemGroups).toEqual([expect.objectContaining({ id: itemId, title: 'Item', status: 'open' })])

      await planWorkItem(itemId, [step('Step')], s.actor)
      expect(await listed()).toMatchObject({ unplannedWorkItemCount: 0, taskCount: 2 })
      const other = await s.item('Dropped', [planId])
      await updateWorkItemStatus(other, 'wont_do', s.actor)
      expect((await listed()).unplannedWorkItemCount).toBe(0)
    })

    it('starts the item with its first task, and leaves resolving it to someone', async () => {
      const s = await seed()
      const itemId = await s.item('Item')
      const [a, b] = await s.add({ workItemId: itemId }, 'A', 'B')
      await updateTask(a, { priority: 'high' }, s.actor)
      expect((await itemOf(s, itemId)).status).toBe('open')
      await updateTaskStatus(a, 'in_progress', s.actor)
      expect((await itemOf(s, itemId)).status).toBe('in_progress')
      await updateTaskStatus(a, 'done', s.actor)
      await updateTask(b, { status: 'done' }, s.actor)
      expect(await itemOf(s, itemId)).toMatchObject({ status: 'in_progress', completedTaskCount: 2 })
    })

    it('does not reopen a closed item or change a mirrored one', async () => {
      const s = await seed()
      const closed = await s.item('Closed')
      await updateWorkItemStatus(closed, 'resolved', s.actor)
      const mirrored = await s.item('Mirrored')
      await db.update(workItems).set({ source: 'github' }).where(eq(workItems.id, mirrored))
      for (const itemId of [closed, mirrored]) {
        const [step] = await s.add({ workItemId: itemId }, 'Step')
        await updateTaskStatus(step, 'in_progress', s.actor)
      }
      expect((await itemOf(s, closed)).status).toBe('resolved')
      expect((await itemOf(s, mirrored)).status).toBe('open')
    })
  })

  describe(`starting an item's task in a gated product (${label})`, () => {
    it('needs one of the item’s open plans to be approved', async () => {
      const s = await seed()
      await setProductWorkflowLevel(s.productId, 'gated', s.actor)
      const itemId = await s.item('Item')
      const [taskId] = await s.add({ workItemId: itemId }, 'Step')
      await expect(updateTaskStatus(taskId, 'in_progress', s.actor)).rejects.toThrow('needs to be in a code plan')

      const planId = await s.plan('Unapproved', 'draft')
      await linkWorkItemToPlan(itemId, planId, s.actor)
      await expect(updateTaskStatus(taskId, 'in_progress', s.actor)).rejects.toThrow('gated review workflow')

      await setProductWorkflowLevel(s.productId, 'open', s.actor)
      expect((await updateTaskStatus(taskId, 'in_progress', s.actor))!.status).toBe('in_progress')
    })
  })
}
