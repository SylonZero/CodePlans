// Tasks read in the order people give them: a fractional `position` within
// their owner (a work item or a code plan). Tasks without one come after, in
// title order. Agents number their tasks ("T1 …", "Phase 10 …"), so numbers
// inside titles compare as numbers: T2 before T10.
//
// Callers never handle positions. They place a task after another one, or send
// the order they want; the functions below work out the numbers to store.
type Orderable = { title: string; createdAt: string | Date; position?: number | null }
type Placed = { id: string; position: number | null }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const time = (v: string | Date) => (v instanceof Date ? v.getTime() : Date.parse(v) || 0)
const byTitle = (a: Orderable, b: Orderable) => collator.compare(a.title.trim(), b.title.trim())
const byAge = (a: Orderable, b: Orderable) => time(a.createdAt) - time(b.createdAt)

export function compareTasks(a: Orderable, b: Orderable): number {
  const pa = a.position ?? null
  const pb = b.position ?? null
  if (pa === null && pb === null) return byTitle(a, b) || byAge(a, b)
  if (pa === null) return 1
  if (pb === null) return -1
  // Two tasks added at the same moment can share a position.
  return pa - pb || byAge(a, b) || byTitle(a, b)
}

export function sortTasks<T extends Orderable>(tasks: T[]): T[] {
  return [...tasks].sort(compareTasks)
}

/** The tasks whose stored position changes when a group is numbered 1, 2, 3 … in this order. */
export function renumber(order: Placed[]): { id: string; position: number }[] {
  return order.map((t, i) => ({ id: t.id, position: i + 1, was: t.position }))
    .filter((t) => t.position !== t.was)
    .map(({ id, position }) => ({ id, position }))
}

/**
 * Where a task goes among `group` (the owner's other tasks, in display order).
 * `after` is the task to follow, null for first, or undefined for last.
 *
 * Normally that is the midpoint between its neighbours and nothing else moves.
 * When the group has no complete order yet, or the gap can't be split any
 * further, the group is numbered afresh in the order shown and `renumbered`
 * lists the other tasks to update.
 */
export function placeTask(group: Placed[], after: string | null | undefined): { position: number; renumbered: { id: string; position: number }[] } {
  const slot = after === undefined ? group.length : after === null ? 0 : group.findIndex((t) => t.id === after) + 1
  if (after && slot === 0) throw new Error('The task to place this one after is not in the same list.')

  if (group.every((t) => t.position !== null)) {
    const before = group[slot - 1]?.position ?? null
    const next = group[slot]?.position ?? null
    if (before === null) return { position: next === null ? 1 : next - 1, renumbered: [] }
    if (next === null) return { position: before + 1, renumbered: [] }
    const middle = (before + next) / 2
    if (middle > before && middle < next) return { position: middle, renumbered: [] }
  }
  const placed: Placed = { id: '', position: null }
  const all = renumber([...group.slice(0, slot), placed, ...group.slice(slot)])
  return { position: slot + 1, renumbered: all.filter((t) => t.id !== '') }
}
