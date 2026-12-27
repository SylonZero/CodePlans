import { OPEN_WORK_ITEM_STATUSES } from './work-item-buckets'

type GroupItem = { id: string; status: string }

export type TaskGroup<T, I> = {
  /** Null for the plan's own tasks. */
  item: I | null
  tasks: T[]
  done: number
  /** An open work item nobody has broken into tasks yet. */
  unplanned: boolean
  /** The item is resolved or won't be done, so its group starts folded. */
  closed: boolean
}

const isOpen = (item: GroupItem) => (OPEN_WORK_ITEM_STATUSES as readonly string[]).includes(item.status)

/**
 * A plan's task list, grouped by what each task belongs to: the plan's own
 * tasks first, then one group per linked work item, in the order given.
 */
export function groupPlanTasks<T extends { workItemId?: string | null; status: string }, I extends GroupItem>(tasks: T[], items: I[]): TaskGroup<T, I>[] {
  const group = (item: I | null): TaskGroup<T, I> => {
    const own = tasks.filter((t) => (t.workItemId ?? null) === (item?.id ?? null))
    return {
      item,
      tasks: own,
      done: own.filter((t) => t.status === 'done').length,
      unplanned: !!item && own.length === 0 && isOpen(item),
      closed: !!item && !isOpen(item),
    }
  }
  return [group(null), ...items.map(group)]
}

/** The open work items nobody has broken into tasks yet. */
export function unplannedWorkItems<I extends GroupItem>(items: I[], tasks: { workItemId?: string | null }[]): I[] {
  const planned = new Set(tasks.map((t) => t.workItemId))
  return items.filter((i) => isOpen(i) && !planned.has(i.id))
}

/** `ids` with `id` moved after another one, or first (null). */
export function placeAfter(ids: string[], id: string, after: string | null): string[] {
  const rest = ids.filter((x) => x !== id)
  const at = after === null ? 0 : rest.indexOf(after) + 1
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}
