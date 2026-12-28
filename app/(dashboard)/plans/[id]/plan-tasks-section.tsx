'use client'

import { useCallback, useState, useTransition } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { updateTaskStatusAction, updateTaskPriorityAction, updateTaskAssigneeAction, moveTaskAction } from '../../actions'
import { Checkbox } from '@/components/ui/checkbox'
import { TaskPanel, type TaskRow } from './task-panel'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ChevronDown, ChevronRight, Clock, List, LayoutGrid, ExternalLink, Plus } from 'lucide-react'
import { QuickAddTask, taskStatusIcons, taskStatusLabels, taskStatusStyles, useTaskOrder } from '@/components/task-list'
import { groupPlanTasks, type TaskGroup } from '@/lib/task-groups'
import type { CodePlanDetail } from '@/lib/db/queries'
import type { Task, TaskStatus } from '@/lib/types'
import { cn } from '@/lib/utils'
import { ActivationNotice, type ApprovalNeeds } from '@/components/activation-notice'

const priorityStyles = {
  low: 'bg-muted text-muted-foreground',
  medium: 'bg-chart-2/20 text-chart-2',
  high: 'bg-warning/20 text-warning',
  critical: 'bg-destructive/20 text-destructive',
}

type MemberOption = { id: string; name: string }
type PlanOption = { id: string; title: string }
type LinkedItem = CodePlanDetail['workItemGroups'][number]

function PlanBulkBar({
  selected,
  members,
  planId,
  workItems,
  otherPlans,
  onClear,
}: {
  selected: string[]
  members: MemberOption[]
  planId: string
  workItems: LinkedItem[]
  otherPlans: PlanOption[]
  onClear: () => void
}) {
  const [isPending, startTransition] = useTransition()

  function apply(fn: (id: string) => Promise<{ error: string } | void>) {
    startTransition(async () => {
      // The review workflow may block some tasks (e.g. starting work on an unapproved plan in a gated product).
      const errors = new Set<string>()
      for (const id of selected) {
        try {
          const result = await fn(id)
          if (result?.error) errors.add(result.error)
        } catch (e) {
          errors.add(e instanceof Error ? e.message : 'Could not change a task')
        }
      }
      for (const error of errors) toast.error(error)
      onClear()
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-sm">
      <span className="font-medium">{selected.length} selected</span>
      <Select onValueChange={(v) => apply((id) => updateTaskStatusAction(id, v as TaskStatus))}>
        <SelectTrigger disabled={isPending} className="h-7 w-[130px] text-xs"><SelectValue placeholder="Set status" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="not_started">Not Started</SelectItem>
          <SelectItem value="in_progress">In Progress</SelectItem>
          <SelectItem value="done">Completed</SelectItem>
        </SelectContent>
      </Select>
      <Select onValueChange={(v) => apply((id) => updateTaskPriorityAction(id, v as 'low' | 'medium' | 'high' | 'critical'))}>
        <SelectTrigger disabled={isPending} className="h-7 w-[130px] text-xs"><SelectValue placeholder="Set priority" /></SelectTrigger>
        <SelectContent>
          {(['low', 'medium', 'high', 'critical'] as const).map((prio) => (
            <SelectItem key={prio} value={prio} className="capitalize">{prio}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {members.length > 0 && (
        <Select onValueChange={(v) => apply((id) => updateTaskAssigneeAction(id, v === 'none' ? null : v))}>
          <SelectTrigger disabled={isPending} className="h-7 w-[140px] text-xs"><SelectValue placeholder="Assign to" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Unassigned</SelectItem>
            {members.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {(workItems.length > 0 || otherPlans.length > 0) && (
        <Select onValueChange={(v) => {
          const [kind, target] = v.split(':')
          apply((id) => moveTaskAction(id, kind === 'item' ? { workItemId: target } : { codePlanId: target }))
        }}>
          <SelectTrigger disabled={isPending} className="h-7 w-[170px] text-xs"><SelectValue placeholder="Move to…" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={`plan:${planId}`}>This plan itself</SelectItem>
            {workItems.length > 0 && (
              <SelectGroup>
                <SelectLabel>Work items</SelectLabel>
                {workItems.map((i) => <SelectItem key={i.id} value={`item:${i.id}`}>{i.title}</SelectItem>)}
              </SelectGroup>
            )}
            {otherPlans.length > 0 && (
              <SelectGroup>
                <SelectLabel>Other plans</SelectLabel>
                {otherPlans.map((p) => <SelectItem key={p.id} value={`plan:${p.id}`}>{p.title}</SelectItem>)}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      )}
      <Button variant="ghost" size="sm" className="ml-auto h-7" onClick={onClear}>Clear</Button>
    </div>
  )
}

const checkboxClass = 'border-muted-foreground/60 bg-background data-[state=checked]:bg-primary data-[state=checked]:border-primary'
const COLUMNS = 5

/** One group of a plan's task list: the plan's own tasks, or one work item's. */
function TaskGroupRows({ group, planId, grouped, selected, onSelect, onOpen }: {
  group: TaskGroup<Task, LinkedItem>
  planId: string
  /** False when the plan has no work items, so its own tasks need no heading. */
  grouped: boolean
  selected: Set<string>
  onSelect: (ids: string[], on: boolean) => void
  onOpen: (id: string) => void
}) {
  const { item } = group
  const [expanded, setExpanded] = useState(!group.closed)
  const [adding, setAdding] = useState(false)
  const { ordered, rowProps, handle } = useTaskOrder(group.tasks)
  const ids = ordered.map((t) => t.id)

  return (
    <TableBody className="border-b border-border">
      {grouped && (
        <TableRow className="bg-muted/40 hover:bg-muted/40">
          <TableCell>
            {ids.length > 0 && (
              <Checkbox
                aria-label={`Select all tasks of ${item?.title ?? 'the plan itself'}`}
                className={cn('ml-6', checkboxClass)}
                checked={ids.every((id) => selected.has(id))}
                onCheckedChange={(checked) => onSelect(ids, checked === true)}
              />
            )}
          </TableCell>
          <TableCell colSpan={COLUMNS - 1}>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
                className="flex items-center gap-1 text-left text-sm font-semibold whitespace-normal">
                {expanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                {item?.title ?? 'Plan tasks'}
              </button>
              {item && (
                <>
                  <Badge variant="outline" className="text-xs capitalize">{item.type.replace('_', ' ')}</Badge>
                  <Badge variant="outline" className="text-xs capitalize">{item.status === 'wont_do' ? "Won't do" : item.status.replace('_', ' ')}</Badge>
                  <Link href={`/work-items?item=${item.id}`} className="text-xs text-muted-foreground hover:text-accent">View item</Link>
                </>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {group.unplanned ? 'Not planned yet' : ids.length > 0 ? `${group.done} of ${ids.length} done` : 'No tasks'}
              </span>
              {!group.closed && (
                <Button variant="ghost" size="sm" className="h-7" aria-label={`Add a task to ${item?.title ?? 'the plan itself'}`}
                  onClick={() => { setExpanded(true); setAdding(true) }}>
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add
                </Button>
              )}
            </div>
          </TableCell>
        </TableRow>
      )}
      {expanded && ordered.map((task) => {
        const StatusIcon = taskStatusIcons[task.status]
        return (
          <TableRow
            key={task.id}
            data-task-row
            {...rowProps(task.id)}
            data-state={selected.has(task.id) ? 'selected' : undefined}
            className="cursor-pointer data-drop-target:bg-muted"
            onClick={() => onOpen(task.id)}
          >
            <TableCell onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-1">
                {handle(task)}
                <Checkbox
                  aria-label={`Select ${task.title}`}
                  className={checkboxClass}
                  checked={selected.has(task.id)}
                  onCheckedChange={(checked) => onSelect([task.id], checked === true)}
                />
              </div>
            </TableCell>
            <TableCell>
              <div className={cn('flex items-center gap-1.5 whitespace-nowrap', taskStatusStyles[task.status])}>
                <StatusIcon className="h-4 w-4" />
                <span className="text-sm">{taskStatusLabels[task.status]}</span>
              </div>
            </TableCell>
            <TableCell className="max-w-md">
              <span className={cn('font-medium text-sm whitespace-normal break-words', task.status === 'done' && 'line-through text-muted-foreground')}>
                {task.title}
              </span>
              {task.status === 'in_progress' && task.percentComplete != null && task.percentComplete > 0 && (
                <span className="ml-1.5 text-xs text-muted-foreground">{task.percentComplete}%</span>
              )}
              {task.externalKey && (
                <span className="ml-1.5 inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                  {task.externalKey}
                  {task.externalUrl && (
                    <a href={task.externalUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </span>
              )}
            </TableCell>
            <TableCell>
              <Badge variant="secondary" className={cn('text-xs capitalize', priorityStyles[task.priority])}>
                {task.priority}
              </Badge>
            </TableCell>
            <TableCell>
              {task.estimatedEffort || task.actualEffort ? (
                <div className="flex items-center gap-1 text-sm text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  {task.actualEffort ?? task.estimatedEffort}h
                </div>
              ) : '-'}
            </TableCell>
          </TableRow>
        )
      })}
      {expanded && (adding || !grouped) && (
        <TableRow className="hover:bg-transparent">
          <TableCell />
          <TableCell colSpan={COLUMNS - 1}>
            <QuickAddTask key={String(adding)} owner={item ? { workItemId: item.id } : { codePlanId: planId }} autoFocus={adding}
              placeholder="Add a task: type a title and press Enter" />
          </TableCell>
        </TableRow>
      )}
    </TableBody>
  )
}

/** A plan's tasks, grouped by work item: list view by default, kanban behind a toggle. */
export function PlanTasksSection({
  tasks,
  workItems = [],
  planId,
  planTitle = '',
  members = [],
  assignees = [],
  otherPlans = [],
  startBlocked = null,
}: {
  tasks: Task[]
  /** Linked work items, in the order their tasks are listed. */
  workItems?: LinkedItem[]
  planId: string
  planTitle?: string
  /** People a task can be assigned to. */
  members?: MemberOption[]
  /** People tasks are assigned to now, who may since have lost access. */
  assignees?: MemberOption[]
  otherPlans?: PlanOption[]
  /** The review workflow won't let this plan's tasks start yet. */
  startBlocked?: { byWorkflow: boolean; reasons: string[]; needs: ApprovalNeeds } | null
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // The open task is in the URL (?task=<id>) so My Work and notification links can deep-link.
  const searchParams = useSearchParams()
  const openTaskId = searchParams.get('task')
  const setOpenTaskId = useCallback((id: string | null) => {
    const params = new URLSearchParams(window.location.search)
    if (id) params.set('task', id)
    else params.delete('task')
    const q = params.toString()
    window.history.pushState(null, '', `${window.location.pathname}${q ? `?${q}` : ''}`)
  }, [])

  const openTask: TaskRow | null = (() => {
    const t = tasks.find((x) => x.id === openTaskId)
    if (!t) return null
    return {
      ...t,
      planId,
      planTitle,
      assetName: null,
      assigneeName: [...members, ...assignees].find((m) => m.id === t.assigneeId)?.name ?? null,
    }
  })()
  const [view, setView] = useState<'list' | 'board'>('list')
  const groups = groupPlanTasks(tasks, workItems)
  const onSelect = (ids: string[], on: boolean) => setSelected((prev) => {
    const next = new Set(prev)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    return next
  })

  const tasksByStatus = {
    not_started: tasks.filter((t) => t.status === 'not_started'),
    in_progress: tasks.filter((t) => t.status === 'in_progress'),
    done: tasks.filter((t) => t.status === 'done'),
  }

  return (
    <div className="space-y-4">
      <TaskPanel
        open={!!openTask}
        mode="view"
        task={openTask}
        plans={[]}
        members={members}
        onClose={() => setOpenTaskId(null)}
      />
      {startBlocked && (
        <ActivationNotice tone="blocked" needs={startBlocked.needs} otherReasons={startBlocked.reasons}
          title={startBlocked.byWorkflow ? 'Tasks can’t start yet: the product uses a gated review workflow and no approval covers this plan’s current version.' : 'Starting tasks is blocked.'} />
      )}
      <div className="flex justify-end">
        <div className="flex border border-border rounded-md">
          <Button variant={view === 'list' ? 'secondary' : 'ghost'} size="icon" className="h-8 w-8 rounded-r-none" title="List view" onClick={() => setView('list')}>
            <List className="h-4 w-4" />
          </Button>
          <Button variant={view === 'board' ? 'secondary' : 'ghost'} size="icon" className="h-8 w-8 rounded-l-none" title="Board view" onClick={() => setView('board')}>
            <LayoutGrid className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {view === 'list' ? (
        <Card className="bg-card border-border">
          {selected.size > 0 && (
            <PlanBulkBar
              selected={[...selected]}
              members={members}
              planId={planId}
              workItems={workItems}
              otherPlans={otherPlans}
              onClear={() => setSelected(new Set())}
            />
          )}
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-16">
                  <Checkbox
                    aria-label="Select all tasks"
                    className={cn('ml-6', checkboxClass)}
                    checked={tasks.length > 0 && tasks.every((t) => selected.has(t.id))}
                    onCheckedChange={(checked) => onSelect(tasks.map((t) => t.id), checked === true)}
                  />
                </TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Task</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Effort</TableHead>
              </TableRow>
            </TableHeader>
            {groups.map((group) => (
              <TaskGroupRows key={group.item?.id ?? 'plan'} group={group} planId={planId} grouped={workItems.length > 0}
                selected={selected} onSelect={onSelect} onOpen={setOpenTaskId} />
            ))}
          </Table>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          {(['not_started', 'in_progress', 'done'] as TaskStatus[]).map((status) => {
            const statusTasks = tasksByStatus[status]
            const StatusIcon = taskStatusIcons[status]
            const badgeStyles = { not_started: '', in_progress: 'bg-chart-1/20 text-chart-1', done: 'bg-accent/20 text-accent' }
            return (
              <div key={status}>
                <div className="flex items-center gap-2 mb-4">
                  <StatusIcon className={cn('h-4 w-4', taskStatusStyles[status])} />
                  <h3 className="font-medium">{taskStatusLabels[status]}</h3>
                  <Badge variant="secondary" className={cn('text-xs', badgeStyles[status])}>
                    {statusTasks.length}
                  </Badge>
                </div>
                <div className="space-y-3">
                  {statusTasks.slice(0, status === 'done' ? 5 : undefined).map((task) => (
                    <Card
                      key={task.id}
                      className={cn(
                        'bg-card border-border',
                        status === 'in_progress' && 'border-l-2 border-l-chart-1',
                        status === 'done' && 'opacity-75'
                      )}
                    >
                      <CardContent className="p-4">
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <span className={cn('font-medium text-sm', status === 'done' && 'line-through text-muted-foreground')}>
                            {task.title}
                            {task.externalKey && (
                              <span className="ml-1.5 text-xs text-muted-foreground font-normal">{task.externalKey}</span>
                            )}
                          </span>
                          {status !== 'done' && (
                            <Badge variant="secondary" className={cn('text-xs shrink-0', priorityStyles[task.priority])}>
                              {task.priority}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs text-muted-foreground">{task.workItemTitle}</span>
                          {(task.estimatedEffort || task.actualEffort) && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Clock className="h-3 w-3" />
                              {task.actualEffort ?? task.estimatedEffort}h
                            </div>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                  {status === 'done' && statusTasks.length > 5 && (
                    <p className="text-sm text-muted-foreground text-center py-2">
                      +{statusTasks.length - 5} more completed
                    </p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
