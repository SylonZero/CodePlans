'use client'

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
import { BadgeCheck, BookPlus, ChevronDown, ChevronUp, Pencil, Archive } from 'lucide-react'
import { cn, formatDateShort } from '@/lib/utils'
import { deletedReceipt } from '@/lib/capability-receipt'
import { choiceProblem, defaultRecordChoice, RecordChoiceFields, toRecordChange } from '@/components/record-changes'
import { recordChangeAction, updateCapabilityAction, removeCapabilityAction } from '../../actions'
import type { AssetRecord, AssetCapability } from '@/lib/db/queries'
import type { CaptureCapability, CaptureItem, RecordCapture, RecordProposal } from '@/lib/db/record-proposals'
import type { RecordChange } from '@/lib/record-changes'
import { ProposedChanges } from './record-proposals'
import type { CapabilityDelivery } from '@/lib/db/capability-deliveries'
import type { WorkItemSeverity } from '@/lib/types'

const severityStyles: Record<WorkItemSeverity, string> = {
  low: 'bg-muted text-muted-foreground',
  medium: 'bg-chart-2/20 text-chart-2',
  high: 'bg-warning/20 text-warning',
  critical: 'bg-destructive/20 text-destructive',
}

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
  proposals,
  capture,
  canEdit,
}: {
  assetId: string
  record: AssetRecord
  /** Pending ones. */
  proposals: RecordProposal[]
  /** What recording a candidate needs: its linked specs and the current core features. */
  capture: RecordCapture
  canEdit: boolean
}) {
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const [error, setError] = useState('')
  const [adding, setAdding] = useState<CaptureItem | null>(null)

  const active = record.capabilities.filter((c) => c.status === 'active')
  const removed = record.capabilities.filter((c) => c.status === 'removed')

  const save = (change: RecordChange) =>
    startTransition(async () => {
      setError('')
      const res = await recordChangeAction(assetId, change)
      if (res.error) return setError(res.error)
      setAdding(null)
      router.refresh()
    })

  return (
    <div className="space-y-4">
      {adding && (
        <AddToRecordDialog
          key={adding.id}
          item={adding}
          features={capture.capabilities[assetId] ?? []}
          error={error}
          isPending={isPending}
          onClose={() => { setAdding(null); setError('') }}
          onSave={save}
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

      <ProposedChanges proposals={proposals} canEdit={canEdit} />

      {canEdit && record.candidates.length > 0 && (
        <Card className="bg-card border-accent/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              {record.candidates.length} delivered item{record.candidates.length === 1 ? ' isn’t' : 's aren’t'} in
              this asset&apos;s record yet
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
                  <Button size="sm" variant="outline" disabled={isPending} onClick={() => setAdding(capture.items.find((i) => i.id === c.workItemId) ?? null)}>
                    <BookPlus className="mr-1.5 h-3.5 w-3.5" />
                    Record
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
              Nothing recorded yet. Add resolved features and enhancements here to show what this asset does,
              or have a coding agent run <code>/codeplans-check-record</code> to propose a first draft from the code.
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
          {capability.verifiedAt && (
            <span className="hidden text-xs text-muted-foreground sm:inline" title="When this was last checked against the code">
              Checked {formatDateShort(capability.verifiedAt)}
            </span>
          )}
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
      {expanded && (
        <p className="mt-2 text-xs text-muted-foreground">
          {capability.verifiedAt ? <>Checked against the code {formatDateShort(capability.verifiedAt)}</> : 'Not checked against the code yet.'}
          {capability.verifiedAt && capability.verifiedCommit && <> at <code>{capability.verifiedCommit.slice(0, 12)}</code></>}
          {capability.changedSinceCheck && ', and changed since'}
        </p>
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
  features,
  error,
  isPending,
  onClose,
  onSave,
}: {
  item: CaptureItem
  features: CaptureCapability[]
  error: string
  isPending: boolean
  onClose: () => void
  onSave: (change: RecordChange) => void
}) {
  const [choice, setChoice] = useState(() => defaultRecordChoice(item, features, 'add'))
  const problem = choiceProblem(item, choice)

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>What did it change?</DialogTitle>
          <DialogDescription>{item.title}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            const change = toRecordChange(item, choice, features)
            if (change && !problem) onSave(change)
          }}
        >
          <RecordChoiceFields item={item} capabilities={features} choice={choice} onChange={setChoice} allowLater={false} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={isPending || !!problem}>{isPending ? 'Saving…' : 'Save to record'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
