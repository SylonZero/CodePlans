import { describe, it, expect } from 'vitest'
import { workItemBucket, countWorkItemBuckets, planStaleReason } from '@/lib/work-item-buckets'
import type { CodePlanStatus, WorkItemStatus } from '@/lib/types'

const item = (status: WorkItemStatus, ...plans: CodePlanStatus[]) => ({ status, linkedPlans: plans.map((s) => ({ status: s })) })

describe('workItemBucket', () => {
  it('planned and in-progress items are active whatever their plans', () => {
    expect(workItemBucket(item('planned'))).toBe('active')
    expect(workItemBucket(item('in_progress', 'draft'))).toBe('active')
  })

  it('open items are backlog with no plan or only draft plans', () => {
    expect(workItemBucket(item('open'))).toBe('backlog')
    expect(workItemBucket(item('open', 'draft', 'draft'))).toBe('backlog')
  })

  it('open items are active once a linked plan is past draft', () => {
    expect(workItemBucket(item('open', 'active'))).toBe('active')
    expect(workItemBucket(item('open', 'draft', 'completed'))).toBe('active')
  })

  it('resolved and wont_do items are in neither bucket', () => {
    expect(workItemBucket(item('resolved', 'active'))).toBeNull()
    expect(workItemBucket(item('wont_do'))).toBeNull()
  })

  it('the two buckets add up to the old open total', () => {
    const counts = countWorkItemBuckets([
      item('open'), item('open', 'active'), item('planned'), item('in_progress'), item('resolved'), item('wont_do'),
    ])
    expect(counts).toEqual({ active: 3, backlog: 1, open: 4 })
  })
})

describe('planStaleReason', () => {
  const plan = (status: CodePlanStatus, done: number, total: number, releaseStatus?: string) =>
    ({ status, completedTaskCount: done, taskCount: total, releaseStatus })

  it('an active plan with every task done is stale', () => {
    expect(planStaleReason(plan('active', 3, 3))).toBe('all_tasks_done')
    expect(planStaleReason(plan('active', 2, 3))).toBeNull()
    expect(planStaleReason(plan('active', 0, 0))).toBeNull()
    expect(planStaleReason(plan('draft', 3, 3))).toBeNull()
  })

  it('is not all done while an open linked work item has no tasks', () => {
    expect(planStaleReason({ ...plan('active', 3, 3), unplannedWorkItemCount: 1 })).toBeNull()
    expect(planStaleReason({ ...plan('active', 3, 3), unplannedWorkItemCount: 0 })).toBe('all_tasks_done')
  })

  it('a draft or active plan on a shipped release is stale', () => {
    expect(planStaleReason(plan('active', 1, 3, 'shipped'))).toBe('release_shipped')
    expect(planStaleReason(plan('draft', 0, 0, 'shipped'))).toBe('release_shipped')
    expect(planStaleReason(plan('active', 1, 3, 'in_progress'))).toBeNull()
  })

  it('completed and cancelled plans are never stale', () => {
    expect(planStaleReason(plan('completed', 3, 3, 'shipped'))).toBeNull()
    expect(planStaleReason(plan('cancelled', 3, 3, 'shipped'))).toBeNull()
  })
})
