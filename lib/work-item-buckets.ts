// How "open" work items split for counting. One number for everything not yet
// resolved only ever grows, because follow-ups, debt and QA findings are logged
// faster than anyone plans them. Splitting it shows what is being worked on
// apart from what is only recorded.
import type { CodePlanStatus, WorkItemStatus } from '@/lib/types'

export const OPEN_WORK_ITEM_STATUSES = ['open', 'planned', 'in_progress'] as const satisfies readonly WorkItemStatus[]

export type WorkItemBucket = 'active' | 'backlog'

type Bucketable = { status: WorkItemStatus; linkedPlans: { status: CodePlanStatus }[] }

/**
 * Active: planned or in progress, or open with a linked plan past draft.
 * Backlog: open with no plan, or only draft plans. Null once resolved or won't do.
 */
export function workItemBucket(item: Bucketable): WorkItemBucket | null {
  if (item.status === 'planned' || item.status === 'in_progress') return 'active'
  if (item.status !== 'open') return null
  return item.linkedPlans.some((p) => p.status !== 'draft') ? 'active' : 'backlog'
}

export function countWorkItemBuckets(items: Bucketable[]) {
  let active = 0
  let backlog = 0
  for (const item of items) {
    const bucket = workItemBucket(item)
    if (bucket === 'active') active += 1
    else if (bucket === 'backlog') backlog += 1
  }
  return { active, backlog, open: active + backlog }
}

/** Why a plan that isn't completed looks finished, or null. */
export type PlanStaleReason = 'all_tasks_done' | 'release_shipped'

export function planStaleReason(plan: {
  status: CodePlanStatus
  taskCount: number
  completedTaskCount: number
  /** Open linked work items without any tasks: work the plan's own count can't see. */
  unplannedWorkItemCount?: number
  releaseStatus?: string | null
}): PlanStaleReason | null {
  if (plan.status !== 'draft' && plan.status !== 'active') return null
  if (plan.releaseStatus === 'shipped') return 'release_shipped'
  if (plan.status === 'active' && plan.taskCount > 0 && plan.completedTaskCount === plan.taskCount && !plan.unplannedWorkItemCount) return 'all_tasks_done'
  return null
}

export const PLAN_STALE_LABELS: Record<PlanStaleReason, string> = {
  all_tasks_done: 'All tasks done, plan still active',
  release_shipped: 'Release shipped, plan not completed',
}
