'use client'

import { useOptimistic, useRef, useState, useTransition } from 'react'
import { Circle, CheckCircle2, GripVertical, Play } from 'lucide-react'
import { toast } from 'sonner'
import { createTaskAction, moveTaskAfterAction } from '@/app/(dashboard)/actions'
import { Input } from '@/components/ui/input'
import type { TaskOwner } from '@/lib/db/plan-tasks'
import { placeAfter } from '@/lib/task-groups'
import type { TaskStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export const taskStatusLabels: Record<TaskStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  done: 'Done',
}
export const taskStatusIcons: Record<TaskStatus, typeof Circle> = {
  not_started: Circle,
  in_progress: Play,
  done: CheckCircle2,
}
export const taskStatusStyles: Record<TaskStatus, string> = {
  not_started: 'text-muted-foreground',
  in_progress: 'text-chart-1',
  done: 'text-accent',
}

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback)

/** Type a title, press Enter, and the task goes to the end of the owner's list. */
export function QuickAddTask({ owner, placeholder, autoFocus, className, onAdded }: {
  owner: TaskOwner
  placeholder: string
  autoFocus?: boolean
  className?: string
  onAdded?: () => Promise<unknown> | void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [isPending, startTransition] = useTransition()

  function submit() {
    const input = inputRef.current
    const title = input?.value.trim()
    if (!input || !title) return
    const fd = new FormData()
    fd.set('title', title)
    startTransition(async () => {
      try {
        await createTaskAction(owner, fd)
        input.value = ''
        await onAdded?.()
      } catch (e) {
        toast.error(message(e, 'Could not add the task'))
      }
    })
  }

  return (
    <Input
      ref={inputRef}
      aria-label={placeholder}
      placeholder={placeholder}
      autoFocus={autoFocus}
      readOnly={isPending}
      aria-busy={isPending}
      className={cn('border-none px-0 shadow-none focus-visible:ring-0', className)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!isPending) submit() } }}
    />
  )
}

/**
 * Manual order for one owner's tasks: drag a row by its handle, or focus the
 * handle and press the arrow keys. The list shows the new order at once and
 * falls back to the saved one if the move is refused.
 */
export function useTaskOrder<T extends { id: string; title: string }>(tasks: T[], onMoved?: () => Promise<unknown> | void) {
  const [, startTransition] = useTransition()
  const [order, setOrder] = useOptimistic(tasks.map((t) => t.id))
  // A ref, so the first dragover after the drag starts already sees it.
  const dragging = useRef<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const ordered = order.flatMap((id) => byId.get(id) ?? [])

  function move(id: string, after: string | null) {
    const next = placeAfter(order, id, after)
    if (next.join() === order.join()) return
    startTransition(async () => {
      setOrder(next)
      try {
        await moveTaskAfterAction(id, after)
        await onMoved?.()
      } catch (e) {
        toast.error(message(e, 'Could not move the task'))
      }
    })
  }

  /** Dropping on a row below puts the task after it; on a row above, before it. */
  function drop(target: string) {
    const id = dragging.current
    if (!id || id === target) return
    const to = order.indexOf(target)
    move(id, order.indexOf(id) < to ? target : order[to - 1] ?? null)
  }

  // Only rows of the list the drag started in accept the drop.
  const accept = (e: React.DragEvent, id: string) => {
    if (!dragging.current) return
    e.preventDefault()
    setOver(dragging.current === id ? null : id)
  }
  const rowProps = (id: string) => ({
    onDragEnter: (e: React.DragEvent) => accept(e, id),
    onDragOver: (e: React.DragEvent) => accept(e, id),
    onDrop: (e: React.DragEvent) => { if (dragging.current) { e.preventDefault(); drop(id) } },
    'data-drop-target': over === id ? '' : undefined,
  })

  const handle = (task: T) => (
    <button
      type="button"
      draggable
      aria-label={`Reorder ${task.title}`}
      title="Drag to reorder, or press the up and down arrow keys"
      className="cursor-grab rounded p-0.5 text-muted-foreground/60 hover:text-foreground focus-visible:text-foreground active:cursor-grabbing"
      onClick={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', task.title)
        const row = e.currentTarget.closest('[data-task-row]')
        if (row) e.dataTransfer.setDragImage(row, 12, 12)
        dragging.current = task.id
      }}
      onDragEnd={() => { dragging.current = null; setOver(null) }}
      onKeyDown={(e) => {
        const at = order.indexOf(task.id)
        if (e.key === 'ArrowUp' && at > 0) { e.preventDefault(); move(task.id, order[at - 2] ?? null) }
        if (e.key === 'ArrowDown' && at < order.length - 1) { e.preventDefault(); move(task.id, order[at + 1]) }
      }}
    >
      <GripVertical className="h-4 w-4" />
    </button>
  )

  return { ordered, rowProps, handle }
}
