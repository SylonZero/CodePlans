'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { QuickAddTask, taskStatusIcons, taskStatusLabels, taskStatusStyles, useTaskOrder } from '@/components/task-list'
import type { TaskWithContext } from '@/lib/db/queries'
import { cn } from '@/lib/utils'
import { listWorkItemTasksAction } from '../actions'
import { TaskPanel } from '../plans/[id]/task-panel'

/** The steps to build a work item, in order. Usable before the item is in any code plan. */
export function WorkItemTasks({ workItemId, members }: { workItemId: string; members: { id: string; name: string }[] }) {
  const [tasks, setTasks] = useState<TaskWithContext[] | null>(null)
  const [error, setError] = useState('')
  // A link to one of the item's tasks (?item=…&task=…) opens it.
  const linkedTask = useSearchParams().get('task')
  const [openId, setOpenId] = useState<string | null>(linkedTask)

  const load = useCallback(async () => {
    try {
      setTasks(await listWorkItemTasksAction(workItemId))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load tasks')
    }
  }, [workItemId])
  useEffect(() => { void load() }, [load])

  const { ordered, rowProps, handle } = useTaskOrder(tasks ?? [], load)
  const found = tasks?.find((t) => t.id === openId)
  // The panel opens over the item itself, so it needs no link back to it.
  const open = found ? { ...found, workItemId: null } : null
  const done = ordered.filter((t) => t.status === 'done').length

  return (
    <section aria-label="Tasks">
      <p className="mb-1.5 flex items-baseline justify-between text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Tasks
        {ordered.length > 0 && <span className="font-normal normal-case tracking-normal">{done} of {ordered.length} done</span>}
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {tasks === null && !error && <p className="text-sm text-muted-foreground">Loading tasks…</p>}
      {tasks?.length === 0 && (
        <p className="text-sm text-muted-foreground">No tasks yet. List the technical steps to build this; they show on any code plan it is linked to.</p>
      )}
      <ol className="divide-y divide-border">
        {ordered.map((task) => {
          const StatusIcon = taskStatusIcons[task.status]
          return (
            <li key={task.id} data-task-row {...rowProps(task.id)} className="flex items-start gap-2 py-1.5 data-drop-target:bg-muted">
              {handle(task)}
              <StatusIcon aria-label={taskStatusLabels[task.status]} className={cn('mt-0.5 h-4 w-4 shrink-0', taskStatusStyles[task.status])} />
              <button type="button" onClick={() => setOpenId(task.id)}
                className={cn('min-w-0 flex-1 break-words text-left text-sm hover:text-accent', task.status === 'done' && 'text-muted-foreground line-through')}>
                {task.title}
              </button>
              {task.assigneeName && <span className="shrink-0 text-xs text-muted-foreground">{task.assigneeName}</span>}
            </li>
          )
        })}
      </ol>
      {tasks && <QuickAddTask owner={{ workItemId }} placeholder="Add a task: type a title and press Enter" onAdded={load} />}
      <TaskPanel open={!!open} mode="view" task={open} plans={[]} members={members}
        onClose={() => { setOpenId(null); void load() }} />
    </section>
  )
}
