'use client'

import { listSpecsAction } from '@/app/(dashboard)/specs/actions'
import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { MarkdownContent } from '@/components/markdown-content'
import { BadgeCheck, GraduationCap, ChevronDown, ChevronUp, Pencil, Archive } from 'lucide-react'
import { cn, formatDateShort } from '@/lib/utils'
import { deletedReceipt } from '@/lib/capability-receipt'
import { graduateWorkItemAction, updateCapabilityAction, removeCapabilityAction } from '../../actions'
import type { AssetRecord, AssetCapability, GraduationCandidate } from '@/lib/db/queries'
import type { CapabilityDelivery } from '@/lib/db/capability-deliveries'
import type { WorkItemSeverity } from '@/lib/types'

const severityStyles: Record<WorkItemSeverity, string> = {
  low: 'bg-muted text-muted-foreground',
  medium: 'bg-chart-2/20 text-chart-2',
  high: 'bg-warning/20 text-warning',
  critical: 'bg-destructive/20 text-destructive',
}

type SpecChoice = { id: string; title: string; version: number }

/** One wording for a spec's delivery, from the same state the review queue uses. */
function specDeliveryText(s: AssetRecord['activeSpecs'][number]) {
  const version = s.deliveredThroughVersion
  if (s.deliveryState === 'delivered') return version === null ? 'Delivered, version not recorded' : `Delivered through v${version}`
  const state = s.deliveryState === 'in_flight' ? 'In progress' : 'No delivery recorded'
  return version === null ? state : `v${version} delivered here${s.deliveryState === 'in_flight' ? ', more in progress' : ''}`
}

export function AssetRecordSection({
  assetId,
  record,
  canEdit,
}: {
  assetId: string
  record: AssetRecord
  canEdit: boolean
}) {
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const [error, setError] = useState('')
  const [adding, setAdding] = useState<{ item: GraduationCandidate; specs: SpecChoice[] } | null>(null)

  const active = record.capabilities.filter((c) => c.status === 'active')
  const removed = record.capabilities.filter((c) => c.status === 'removed')

  const addToRecord = (item: GraduationCandidate, opts: { sourceSpecId?: string; capabilityId?: string; summary?: string } = {}) =>
    startTransition(async () => {
      setError('')
      try {
        await graduateWorkItemAction(item.workItemId, assetId, opts)
        setAdding(null)
        router.refresh()
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not add it to the record')
      }
    })

  // Ask only when there is something to choose: a feature it may improve, or which spec it delivered.
  const startAdding = (item: GraduationCandidate) =>
    startTransition(async () => {
      setError('')
      try {
        const specs = await listSpecsAction('', 'work_item', item.workItemId)
        if (active.length > 0 || specs.length > 1) setAdding({ item, specs })
        else addToRecord(item)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load the specs linked to this item')
      }
    })

  return (
    <div className="space-y-4">
      {error && !adding && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {adding && (
        <AddToRecordDialog
          key={adding.item.workItemId}
          item={adding.item}
          specs={adding.specs}
          features={active}
          error={error}
          isPending={isPending}
          onClose={() => { setAdding(null); setError('') }}
          onAdd={(opts) => addToRecord(adding.item, opts)}
        />
      )}

      {record.activeSpecs.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Specs and what has been delivered</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-3">
              {record.activeSpecs.map((s) => (
                <li key={s.specId} className="text-sm">
                  <Link href={`/specs/${s.specId}`} className="font-medium hover:underline">{s.specTitle}</Link>
                  <p className="text-xs text-muted-foreground">
                    {s.specType}{s.area ? ` · ${s.area}` : ''} · {s.status} · current v{s.currentVersion} · {specDeliveryText(s)}
                  </p>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {canEdit && record.candidates.length > 0 && (
        <Card className="bg-card border-accent/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              {record.candidates.length} resolved feature{record.candidates.length === 1 ? '' : 's'} can join
              this asset&apos;s record
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {record.candidates.map((c) => (
                <li key={c.workItemId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <Link
                      href={`/work-items?item=${c.workItemId}`}
                      className="text-sm font-medium truncate block hover:text-accent transition-colors"
                    >
                      {c.title}
                    </Link>
                    <p className="text-xs text-muted-foreground">resolved {formatDateShort(c.resolvedAt)}</p>
                  </div>
                  <Button size="sm" variant="outline" disabled={isPending} onClick={() => startAdding(c)}>
                    <GraduationCap className="mr-1.5 h-3.5 w-3.5" />
                    Add to record
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Capabilities */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Core features ({active.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {active.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Nothing recorded yet. Add resolved features and enhancements here to show what this asset does.
              The record holds delivered work, never plans.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {active.map((cap) => (
                <CapabilityRow key={cap.id} capability={cap} assetId={assetId} canEdit={canEdit} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Known issues (derived) */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Known issues ({record.knownIssues.length}) <span className="font-normal">— open bugs &amp; UX items</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {record.knownIssues.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">No open bugs or UX issues on this asset.</p>
          ) : (
            <ul className="divide-y divide-border">
              {record.knownIssues.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2">
                  <Link
                    href={`/work-items?item=${item.id}`}
                    className="text-sm truncate hover:text-accent transition-colors"
                  >
                    {item.title}
                  </Link>
                  <Badge variant="secondary" className={cn('text-xs capitalize shrink-0', severityStyles[item.severity])}>
                    {item.severity}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Debt register (derived) */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Debt register ({record.debt.length}) <span className="font-normal">— open tech debt</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {record.debt.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">No open tech debt on this asset.</p>
          ) : (
            <ul className="divide-y divide-border">
              {record.debt.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2">
                  <Link
                    href={`/work-items?item=${item.id}`}
                    className="text-sm truncate hover:text-accent transition-colors"
                  >
                    {item.title}
                  </Link>
                  <Badge variant="secondary" className={cn('text-xs capitalize shrink-0', severityStyles[item.severity])}>
                    {item.severity}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {removed.length > 0 && (
        <Card className="bg-card border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Previously ({removed.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {removed.map((cap) => (
                <li key={cap.id} className="py-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm text-muted-foreground line-through truncate">{cap.title}</span>
                    {cap.removedAt && (
                      <span className="text-xs text-muted-foreground shrink-0">
                        removed {formatDateShort(cap.removedAt)}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

function CapabilityRow({
  capability,
  assetId,
  canEdit,
}: {
  capability: AssetCapability
  assetId: string
  canEdit: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [reason, setReason] = useState('')
  const [isPending, startTransition] = useTransition()
  const router = useRouter()

  function handleSave(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    startTransition(async () => {
      await updateCapabilityAction(capability.id, assetId, fd)
      setEditing(false)
      router.refresh()
    })
  }

  const latest = capability.deliveries.at(-1)
  const release = capability.deliveries.findLast((d) => d.releaseName)

  const confirmRemove = () =>
    startTransition(async () => {
      await removeCapabilityAction(capability.id, assetId, reason)
      setRemoving(false)
      router.refresh()
    })

  return (
    <li className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <BadgeCheck className="h-4 w-4 shrink-0 text-accent" />
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-sm font-medium truncate hover:text-accent transition-colors text-left"
          >
            {capability.title}
          </button>
          {capability.area && <span className="text-xs text-muted-foreground">{capability.area}</span>}
          {latest && (
            <span className="text-xs text-muted-foreground">
              {capability.deliveries.length} deliver{capability.deliveries.length === 1 ? 'y' : 'ies'}, latest {formatDateShort(latest.createdAt)}
            </span>
          )}
          {release && (
            <Badge variant="outline" className="text-xs max-w-56">
              <span className="truncate">{releaseText(release)}</span>
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={cn('h-2 w-2 rounded-full', capability.verifiedAt ? 'bg-accent' : 'bg-muted-foreground/40')}
            title={capability.verifiedAt ? `verified ${formatDateShort(capability.verifiedAt)}` : 'not yet verified against code'}
          />
          {canEdit && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
                <Archive className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Hide' : 'Show'} details of ${capability.title}`}
            className="text-muted-foreground hover:text-foreground"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      {expanded && capability.description && (
        <div className="mt-2 rounded-md border border-border bg-muted/30 px-3 py-2 prose prose-sm dark:prose-invert max-w-none">
          <MarkdownContent>{capability.description}</MarkdownContent>
        </div>
      )}
      {expanded && capability.deliveries.length > 0 && (
        <ol aria-label={`Deliveries of ${capability.title}`} className="mt-2 space-y-2 border-l border-border pl-3">
          {capability.deliveries.map((d) => <DeliveryRow key={d.id} delivery={d} />)}
        </ol>
      )}

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit core feature</DialogTitle>
            <DialogDescription>Describe what the asset does. Its deliveries stay as they are.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`cap-title-${capability.id}`}>Title</Label>
              <Input id={`cap-title-${capability.id}`} name="title" defaultValue={capability.title} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`cap-area-${capability.id}`}>Area</Label>
              <Input id={`cap-area-${capability.id}`} name="area" defaultValue={capability.area ?? ''} placeholder="module, path, domain" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`cap-desc-${capability.id}`}>Description (markdown)</Label>
              <Textarea id={`cap-desc-${capability.id}`} name="description" defaultValue={capability.description} rows={5} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              <Button type="submit" disabled={isPending}>{isPending ? 'Saving…' : 'Save'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove from the record?</DialogTitle>
            <DialogDescription>
              It moves to &quot;Previously&quot;, so the record still shows what the asset used to do.
              Add a one-line reason.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Replaced by the new export pipeline"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRemoving(false)}>Cancel</Button>
            <Button onClick={confirmRemove} disabled={isPending}>
              <Archive className="mr-1.5 h-3.5 w-3.5" />
              {isPending ? 'Removing…' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  )
}

function releaseText(d: CapabilityDelivery) {
  const name = d.releaseVersion ? `${d.releaseName} (${d.releaseVersion})` : d.releaseName
  return d.releaseStatus === 'shipped' ? name : `${name}, not shipped yet`
}

function DeliveryRow({ delivery: d }: { delivery: CapabilityDelivery }) {
  const link = 'hover:text-foreground hover:underline'
  const receipt = deletedReceipt(d)
  return (
    <li className="text-sm">
      <span className="text-muted-foreground">{d.kind === 'introduced' ? 'Introduced' : 'Improved'}</span>{' '}
      {d.workItemId ? <Link href={`/work-items?item=${d.workItemId}`} className="hover:underline">{d.summary}</Link> : d.summary}
      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>{formatDateShort(d.createdAt)}</span>
        {d.codePlanId && <Link href={`/plans/${d.codePlanId}`} className={link}>{d.codePlanTitle}</Link>}
        {d.releaseId && <Link href={`/releases/${d.releaseId}`} className={link}>{releaseText(d)}</Link>}
        {d.specId && <Link href={`/specs/${d.specId}`} className={link}>{d.specTitle}{d.specVersion ? ` v${d.specVersion}` : ''}</Link>}
        {receipt && <span>{receipt}</span>}
      </p>
    </li>
  )
}

function AddToRecordDialog({
  item,
  specs,
  features,
  error,
  isPending,
  onClose,
  onAdd,
}: {
  item: GraduationCandidate
  specs: SpecChoice[]
  features: AssetCapability[]
  error: string
  isPending: boolean
  onClose: () => void
  onAdd: (opts: { sourceSpecId?: string; capabilityId?: string; summary?: string }) => void
}) {
  const [capabilityId, setCapabilityId] = useState('')
  const [summary, setSummary] = useState(item.title)
  const [specId, setSpecId] = useState('')
  const selectClass = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm'
  // Features in the item's own area are the likeliest match.
  const sameArea = (f: AssetCapability) => Number(!!item.area && f.area === item.area)
  const choices = [...features].sort((a, b) => sameArea(b) - sameArea(a) || a.title.localeCompare(b.title))

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add to the record</DialogTitle>
          <DialogDescription>{item.title}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            onAdd({ sourceSpecId: specId || undefined, capabilityId: capabilityId || undefined, summary: capabilityId ? summary : undefined })
          }}
        >
          {features.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="record-feature">What did it change?</Label>
              <select id="record-feature" className={selectClass} value={capabilityId} onChange={(e) => setCapabilityId(e.target.value)}>
                <option value="">It is a new core feature</option>
                <optgroup label="It improves">
                  {choices.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
                </optgroup>
              </select>
            </div>
          )}
          {capabilityId && (
            <div className="space-y-1.5">
              <Label htmlFor="record-summary">What it added, in one line</Label>
              <Input id="record-summary" value={summary} onChange={(e) => setSummary(e.target.value)} required />
            </div>
          )}
          {specs.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="record-spec">Spec it delivered</Label>
              <select id="record-spec" className={selectClass} value={specId} onChange={(e) => setSpecId(e.target.value)} required>
                <option value="">Choose a spec</option>
                {specs.map((s) => <option key={s.id} value={s.id}>{s.title} · v{s.version}</option>)}
              </select>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={isPending}>{isPending ? 'Adding…' : 'Add to record'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
