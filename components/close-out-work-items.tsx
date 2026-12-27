'use client'

import { Checkbox } from '@/components/ui/checkbox'
import type { OpenLinkedWorkItem } from '@/lib/db/close-out'

const STATUS_LABELS: Record<string, string> = { open: 'Open', planned: 'Planned', in_progress: 'In progress' }

/** Ticked to start with: items with no tasks left that nothing else is still working on. */
export function defaultCloseOutSelection(items: OpenLinkedWorkItem[]) {
  return items.filter((i) => !i.mirrored && i.otherOpenPlans.length === 0 && i.unfinishedTaskCount === 0).map((i) => i.id)
}

/**
 * The linked work items a plan or release would leave open, with a checkbox
 * each: ticked ones are resolved when the plan is completed or the release
 * shipped. Shared by both dialogs.
 */
export function CloseOutWorkItems({
  items,
  selected,
  onChange,
  scope,
}: {
  items: OpenLinkedWorkItem[]
  selected: string[]
  onChange: (ids: string[]) => void
  scope: 'plan' | 'release'
}) {
  if (items.length === 0) return null
  const chosen = new Set(selected)
  const selectable = items.filter((i) => !i.mirrored)
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...selected, id] : selected.filter((x) => x !== id))

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {items.length} linked work item{items.length === 1 ? ' is' : 's are'} still open
        </p>
        {selectable.length > 1 && (
          <button
            type="button"
            className="text-xs text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => onChange(chosen.size === selectable.length ? [] : selectable.map((i) => i.id))}
          >
            {chosen.size === selectable.length ? 'Clear all' : 'Select all'}
          </button>
        )}
      </div>
      <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
        {items.map((item) => {
          const notes = item.mirrored
            ? ['Mirrored from a tracker; close it there']
            : [
                item.unfinishedTaskCount > 0 && `${item.unfinishedTaskCount} task${item.unfinishedTaskCount === 1 ? '' : 's'} not done`,
                item.otherOpenPlans.length > 0 && `Also on ${item.otherOpenPlans.map((p) => p.title).join(', ')}`,
              ].filter(Boolean)
          return (
            <li key={item.id}>
              <label className="flex items-start gap-3 px-3 py-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={chosen.has(item.id)}
                  disabled={item.mirrored}
                  onCheckedChange={(v) => toggle(item.id, v === true)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {[STATUS_LABELS[item.status] ?? item.status, ...notes].join(' · ')}
                  </span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        Ticked items are marked resolved when the {scope === 'plan' ? 'plan is completed' : 'release ships'}. The rest stay open.
      </p>
    </div>
  )
}
