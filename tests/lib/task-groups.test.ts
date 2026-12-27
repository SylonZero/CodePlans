import { describe, expect, it } from 'vitest'
import { groupPlanTasks, placeAfter, unplannedWorkItems } from '@/lib/task-groups'

const task = (id: string, workItemId: string | null, status = 'not_started') => ({ id, workItemId, status })
const item = (id: string, status = 'open') => ({ id, status })

describe('groupPlanTasks', () => {
  it('puts the plan’s own tasks first, then each work item in link order', () => {
    const groups = groupPlanTasks(
      [task('prep', null, 'done'), task('b1', 'b'), task('a1', 'a', 'done'), task('a2', 'a')],
      [item('a'), item('b')],
    )
    expect(groups.map((g) => [g.item?.id ?? null, g.tasks.map((t) => t.id), g.done])).toEqual([
      [null, ['prep'], 1], ['a', ['a1', 'a2'], 1], ['b', ['b1'], 0],
    ])
  })

  it('marks open items without tasks as unplanned, and closed ones as closed', () => {
    const groups = groupPlanTasks([], [item('open'), item('started', 'in_progress'), item('done', 'resolved'), item('dropped', 'wont_do')])
    expect(groups.map((g) => [g.unplanned, g.closed])).toEqual([[false, false], [true, false], [true, false], [false, true], [false, true]])
  })
})

describe('placeAfter', () => {
  it('moves an id down, up and to the front', () => {
    expect(placeAfter(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(placeAfter(['a', 'b', 'c'], 'c', 'a')).toEqual(['a', 'c', 'b'])
    expect(placeAfter(['a', 'b', 'c'], 'c', null)).toEqual(['c', 'a', 'b'])
  })
})

describe('unplannedWorkItems', () => {
  it('lists open items without tasks, and ignores closed items and the plan\'s own tasks', () => {
    const items = [{ id: 'planned', status: 'open' }, { id: 'bare', status: 'in_progress' }, { id: 'done', status: 'resolved' }, { id: 'dropped', status: 'wont_do' }]
    expect(unplannedWorkItems(items, [{ workItemId: 'planned' }, { workItemId: null }])).toEqual([items[1]])
    expect(unplannedWorkItems([], [])).toEqual([])
  })
})
