'use client'

import { useId } from 'react'
import Link from 'next/link'
import { Bot } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { CaptureCapability, CaptureItem } from '@/lib/db/record-proposals'
import type { UnfinishedSpec } from '@/lib/db/close-out'
import type { RecordChange } from '@/lib/record-changes'

/** What someone says a delivered item changed. Empty strings mean "not filled in". */
export type RecordChoice = {
  kind: 'later' | 'improve' | 'add' | 'no_change'
  capabilityId: string
  title: string
  description: string
  area: string
  summary: string
  specId: string
  /** An improvement that also rewrites the core feature's text, as an agent may propose. */
  rewrites: boolean
}

/** Starts from an agent's proposal when there is one, else on "Decide later". */
export function defaultRecordChoice(item: CaptureItem, capabilities: CaptureCapability[], start: RecordChoice['kind'] = 'later'): RecordChoice {
  const p = item.proposal
  const kind = p && (p.kind === 'improve' || p.kind === 'add' || p.kind === 'no_change') ? p.kind : start
  const current = kind === 'improve' ? capabilities.find((c) => c.id === p?.capabilityId) : undefined
  return {
    kind: kind === 'improve' && p && !current ? 'later' : kind,
    capabilityId: current?.id ?? '',
    title: p?.title ?? current?.title ?? item.title,
    description: p?.description ?? current?.description ?? item.description,
    area: p?.area ?? current?.area ?? item.area ?? '',
    summary: p?.summary ?? item.title,
    specId: p?.specId ?? (item.specs.length === 1 ? item.specs[0].id : ''),
    rewrites: !!current && [p?.title, p?.description, p?.area].some((v) => v !== undefined),
  }
}

/** What still has to be filled in before a choice can be saved. */
export function choiceProblem(item: CaptureItem, c: RecordChoice): string | null {
  if (c.kind === 'later' || c.kind === 'no_change') return null
  if (c.kind === 'improve' && !c.capabilityId) return 'Choose the core feature it improves.'
  if (c.kind === 'improve' && !c.summary.trim()) return 'Say what it added.'
  if ((c.kind === 'add' || c.rewrites) && !c.title.trim()) return 'Give the core feature a title.'
  if (item.specs.length > 1 && !c.specId) return 'Choose the spec it delivered.'
  return null
}

/** The change a choice stands for, or null for "Decide later". */
export function toRecordChange(item: CaptureItem, c: RecordChoice, capabilities: CaptureCapability[]): RecordChange | null {
  const workItemIds = [item.id]
  if (c.kind === 'later') return null
  if (c.kind === 'no_change') return { kind: 'no_change', workItemIds }
  const text = { title: c.title.trim(), description: c.description, area: c.area.trim() }
  const spec = c.specId ? { specId: c.specId, ...(item.proposal?.specId === c.specId && item.proposal.specVersion ? { specVersion: item.proposal.specVersion } : {}) } : {}
  if (c.kind === 'add') return { kind: 'add', workItemIds, ...text, summary: c.summary.trim() || undefined, ...spec }
  return {
    kind: 'improve', workItemIds, capabilityId: c.capabilityId, summary: c.summary.trim(), ...spec,
    ...(c.rewrites ? { ...text, capabilityRevision: capabilities.find((x) => x.id === c.capabilityId)?.revision } : {}),
  }
}

const selectClass = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'

/** The choices for one item. Core features in the item's own area come first. */
export function RecordChoiceFields({ item, capabilities, choice, onChange, allowLater = true }: {
  item: CaptureItem
  capabilities: CaptureCapability[]
  choice: RecordChoice
  onChange: (choice: RecordChoice) => void
  allowLater?: boolean
}) {
  const id = useId()
  const set = (patch: Partial<RecordChoice>) => onChange({ ...choice, ...patch })
  const sameArea = capabilities.filter((c) => !!item.area && c.area === item.area)
  const others = capabilities.filter((c) => !sameArea.includes(c))
  const options = (list: CaptureCapability[]) => list.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)
  const showText = choice.kind === 'add' || (choice.kind === 'improve' && choice.rewrites)

  return (
    <div className="space-y-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-kind`} className="sr-only">What {item.title} changed</Label>
        <select id={`${id}-kind`} className={selectClass} value={choice.kind}
          onChange={(e) => {
            const kind = e.target.value as RecordChoice['kind']
            // Text for a new core feature starts from the item, not from a feature chosen before.
            const p = item.proposal?.kind === kind ? item.proposal : undefined
            set({ kind, rewrites: false, title: p?.title ?? item.title, description: p?.description ?? item.description, area: p?.area ?? item.area ?? '' })
          }}>
          {allowLater && <option value="later">Decide later</option>}
          {capabilities.length > 0 && <option value="improve">Improves an existing core feature</option>}
          <option value="add">New core feature</option>
          <option value="no_change">No change to what the asset does</option>
        </select>
      </div>
      {choice.kind === 'improve' && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-cap`}>Core feature</Label>
            <select id={`${id}-cap`} className={selectClass} value={choice.capabilityId} onChange={(e) => set({ capabilityId: e.target.value, rewrites: false })}>
              <option value="">Choose a core feature</option>
              {sameArea.length > 0 && others.length > 0
                ? <><optgroup label={item.area}>{options(sameArea)}</optgroup><optgroup label="Other areas">{options(others)}</optgroup></>
                : options(capabilities)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-summary`}>What it added, in one line</Label>
            <Input id={`${id}-summary`} value={choice.summary} maxLength={500} onChange={(e) => set({ summary: e.target.value })} />
          </div>
        </>
      )}
      {showText && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-title`}>{choice.kind === 'add' ? 'What the asset now does' : 'Core feature title'}</Label>
            <Input id={`${id}-title`} value={choice.title} maxLength={500} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-desc`}>{choice.kind === 'add' ? 'Description (markdown)' : 'Updated description (markdown)'}</Label>
            <Textarea id={`${id}-desc`} rows={3} className="max-h-48" value={choice.description} onChange={(e) => set({ description: e.target.value })} />
          </div>
        </>
      )}
      {(choice.kind === 'improve' || choice.kind === 'add') && item.specs.length > 1 && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-spec`}>Spec it delivered</Label>
          <select id={`${id}-spec`} className={selectClass} value={choice.specId} onChange={(e) => set({ specId: e.target.value })}>
            <option value="">Choose a spec</option>
            {item.specs.map((s) => <option key={s.id} value={s.id}>{s.title} · v{s.version}</option>)}
          </select>
        </div>
      )}
    </div>
  )
}

/**
 * "What changed in the record": a choice for every delivered feature or
 * enhancement that nobody has decided on yet. Shared by the complete and ship
 * dialogs.
 */
export function RecordChangesSection({ items, capabilities, choices, onChange }: {
  items: CaptureItem[]
  capabilities: Record<string, CaptureCapability[]>
  choices: Record<string, RecordChoice>
  onChange: (itemId: string, choice: RecordChoice) => void
}) {
  if (items.length === 0) return null
  return (
    <section className="space-y-2" aria-label="What changed in the record">
      <div>
        <p className="text-sm font-medium">What changed in the record</p>
        <p className="text-xs text-muted-foreground">
          Say what each delivered item changed about what its asset does. Anything left on &ldquo;Decide later&rdquo; waits on the asset&apos;s Record tab.
        </p>
      </div>
      <ul className="divide-y divide-border rounded-md border border-border">
        {items.map((item) => {
          const choice = choices[item.id]
          const problem = choice && choiceProblem(item, choice)
          return (
            <li key={item.id} className="space-y-2 px-3 py-3">
              <div>
                <p className="text-sm font-medium">{item.title}</p>
                <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                  {[item.assetName, item.area].filter(Boolean).join(' · ')}
                  {item.proposal && <span className="inline-flex items-center gap-1">
                    {item.assetName && '·'} {item.proposal.proposedByKind === 'agent' && <Bot className="h-3 w-3" />}
                    Proposed by {item.proposal.proposedByKind === 'agent' ? 'an agent' : item.proposal.proposedBy ?? 'someone'}
                  </span>}
                </p>
              </div>
              {!item.assetId ? (
                <p className="text-xs text-muted-foreground">
                  <Link className="underline" href={`/work-items?item=${item.id}`}>Set its asset</Link> to record what it changed.
                </p>
              ) : item.groupedProposal ? (
                <p className="text-xs text-muted-foreground">
                  Part of a proposal that covers several items. <Link className="underline" href={`/assets/${item.assetId}?tab=record`}>Decide it on the Record tab</Link>.
                </p>
              ) : choice && (
                <>
                  <RecordChoiceFields item={item} capabilities={capabilities[item.assetId] ?? []} choice={choice} onChange={(c) => onChange(item.id, c)} />
                  {problem && <p className="text-xs text-warning">{problem}</p>}
                </>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Specs the work creates or revises that are still being written. Closing changes nothing about them. */
export function UnfinishedSpecs({ specs }: { specs: UnfinishedSpec[] }) {
  if (specs.length === 0) return null
  return (
    <div className="text-sm">
      <p className="font-medium">Specs not active yet</p>
      <ul className="mt-1 space-y-1">
        {specs.map((s) => (
          <li key={s.id}>
            <Link href={`/specs/${s.id}`} className="underline">{s.title}</Link>{' '}
            <span className="text-xs text-muted-foreground">{s.status === 'draft' ? 'Draft' : 'In review'}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-muted-foreground">Finishing here leaves them as they are.</p>
    </div>
  )
}
