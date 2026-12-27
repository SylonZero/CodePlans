// Which tasks belong to what. A task has one owner: a work item or a code
// plan. A plan shows its own tasks and those of its linked work items, so
// anything that asks "what are this plan's tasks?" goes through this file
// instead of filtering on tasks.codePlanId.
import { and, asc, eq, inArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { db } from './index'
import { codePlans, tasks, workItems, workItemCodePlans } from './schema'
import { sortTasks } from '@/lib/task-order'

export type TaskOwner = { codePlanId: string } | { workItemId: string }
type OwnerColumns = { codePlanId?: string | null; workItemId?: string | null }
type TaskStatus = 'not_started' | 'in_progress' | 'done'

/** The task's owner. The database guarantees exactly one is set. */
export function taskOwner(task: OwnerColumns): TaskOwner {
  if (task.workItemId && !task.codePlanId) return { workItemId: task.workItemId }
  if (task.codePlanId && !task.workItemId) return { codePlanId: task.codePlanId }
  throw new Error('A task belongs to either a code plan or a work item. Give exactly one.')
}

/** Tasks with exactly this owner (a plan's own tasks, without its work items'). */
export function ownedBy(owner: TaskOwner): SQL {
  return 'workItemId' in owner ? eq(tasks.workItemId, owner.workItemId) : eq(tasks.codePlanId, owner.codePlanId)
}

// The fragments below name tables directly. Drizzle drops the table prefix
// from columns in some select lists, which would be ambiguous in a subquery.

/** SQL condition on `tasks`: the task shows on this plan. */
export function shownOnPlan(planId: string | SQLWrapper): SQL {
  return sql`(tasks.code_plan_id = ${planId} or tasks.work_item_id in (
    select plan_link.work_item_id from work_item_code_plans plan_link where plan_link.code_plan_id = ${planId}
  ))`
}

/**
 * Progress leaves out unfinished tasks of a work item that is already resolved
 * or closed as won't do: nobody is going to do them.
 */
const CLOSED_ITEM_STATUSES = ['resolved', 'wont_do']
export function countsTowardProgress(task: { status: string }, workItemStatus: string | null | undefined): boolean {
  return task.status === 'done' || !workItemStatus || !CLOSED_ITEM_STATUSES.includes(workItemStatus)
}
const countsSql = sql`(tasks.status = 'done' or not exists (
  select 1 from work_items task_item where task_item.id = tasks.work_item_id and task_item.status in ('resolved', 'wont_do')
))`

/** Select-list columns for a query on `code_plans`: progress over the tasks each plan shows. */
export const planTaskCounts = {
  taskCount: sql<number>`(
    select CAST(count(*) AS INTEGER) from tasks where ${shownOnPlan(sql`code_plans.id`)} and ${countsSql}
  )`,
  completedTaskCount: sql<number>`(
    select CAST(count(*) AS INTEGER) from tasks where ${shownOnPlan(sql`code_plans.id`)} and tasks.status = 'done'
  )`,
}

/** Select-list columns for a query on `work_items`: how far its own tasks are. */
export const itemTaskCounts = {
  taskCount: sql<number>`(
    select CAST(count(*) AS INTEGER) from tasks where tasks.work_item_id = work_items.id
  )`,
  completedTaskCount: sql<number>`(
    select CAST(count(*) AS INTEGER) from tasks where tasks.work_item_id = work_items.id and tasks.status = 'done'
  )`,
}

/** Select-list column for a query on `code_plans`: open linked work items nobody has broken into tasks. */
export const unplannedWorkItemCount = sql<number>`(
  select CAST(count(*) AS INTEGER) from work_item_code_plans item_link
  inner join work_items linked_item on linked_item.id = item_link.work_item_id
  where item_link.code_plan_id = code_plans.id and linked_item.status in ('open', 'planned', 'in_progress')
    and not exists (select 1 from tasks where tasks.work_item_id = linked_item.id)
)`

/** Progress per plan, over the tasks it shows. */
export async function planProgress(planIds: string[]): Promise<Map<string, { taskCount: number; completedTaskCount: number }>> {
  if (!planIds.length) return new Map()
  const rows = await db.select({ id: codePlans.id, ...planTaskCounts }).from(codePlans).where(inArray(codePlans.id, planIds))
  return new Map(rows.map(({ id, ...counts }) => [id, counts]))
}

/** One row per plan and task shown on it, for many plans at once. */
export async function planTaskRows(planIds: string[], statuses?: TaskStatus[]) {
  if (!planIds.length) return []
  const status = statuses ? inArray(tasks.status, statuses) : undefined
  const columns = { taskId: tasks.id, status: tasks.status, assigneeId: tasks.assigneeId }
  const [own, viaItems] = await Promise.all([
    db.select({ planId: tasks.codePlanId, ...columns }).from(tasks).where(and(inArray(tasks.codePlanId, planIds), status)),
    db.select({ planId: workItemCodePlans.codePlanId, ...columns }).from(tasks)
      .innerJoin(workItemCodePlans, eq(workItemCodePlans.workItemId, tasks.workItemId))
      .where(and(inArray(workItemCodePlans.codePlanId, planIds), status)),
  ])
  return [...own.map((r) => ({ ...r, planId: r.planId! })), ...viaItems]
}

/** A plan's linked work items in the order their task groups appear: as linked, then oldest first. */
export async function planWorkItems(planId: string) {
  return db
    .select({ id: workItems.id, title: workItems.title, type: workItems.type, status: workItems.status, source: workItems.source })
    .from(workItemCodePlans)
    .innerJoin(workItems, eq(workItemCodePlans.workItemId, workItems.id))
    .where(eq(workItemCodePlans.codePlanId, planId))
    .orderBy(asc(workItemCodePlans.createdAt), asc(workItems.createdAt), asc(workItems.title), asc(workItems.id))
}

/** Tasks in the order a plan lists them: its own first, then each work item's. */
export function sortPlanTasks<T extends Parameters<typeof sortTasks>[0][number] & { workItemId: string | null }>(rows: T[], workItemIds: string[]): T[] {
  return [null, ...workItemIds].flatMap((id) => sortTasks(rows.filter((t) => t.workItemId === id)))
}
