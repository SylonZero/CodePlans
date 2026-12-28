'use client'

import { useId, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bot, Check, Pencil, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { MarkdownContent } from '@/components/markdown-content'
import { formatDateShort } from '@/lib/utils'
import { RECORD_CHANGE_LABELS } from '@/lib/record-changes'
import type { RecordDecision, RecordProposal } from '@/lib/db/record-proposals'
import { confirmStillTrueAction, decideRecordProposalAction } from '../../actions'

/** Changes waiting for a person: accept, edit and accept, or reject with a reason. */
export function ProposedChanges({ proposals, canEdit }: { proposals: RecordProposal[]; canEdit: boolean }) {
  if (proposals.length === 0) return null
  // One check of an asset can confirm many core features. An edited one needs a look of its own.
  const unchanged = proposals.filter((p) => p.kind === 'verify' && !p.capabilityChanged)
  const stillTrue = unchanged.length > 1 ? unchanged : []
  return (
    <Card className="bg-card border-accent/40">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Proposed changes ({proposals.length})</CardTitle>
        <p className="text-xs text-muted-foreground">
          {canEdit ? 'Nothing here is in the record until you accept it.' : 'Waiting for someone who can edit this asset.'}
        </p>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {proposals.filter((p) => !stillTrue.includes(p)).map((p) => <ProposalRow key={p.id} proposal={p} canEdit={canEdit} />)}
          {stillTrue.length > 0 && <StillTrueRow proposals={stillTrue} canEdit={canEdit} />}
        </ul>
      </CardContent>
    </Card>
  )
}

/** Core features an agent found unchanged in the code, confirmed together or one by one. */
function StillTrueRow({ proposals, canEdit }: { proposals: RecordProposal[]; canEdit: boolean }) {
  const router = useRouter()
  const [error, setError] = useState('')
  const [isPending, startTransition] = useTransition()
  const confirm = () =>
    startTransition(async () => {
      setError('')
      const res = await confirmStillTrueAction(proposals[0].assetId, proposals.map((p) => ({ proposalId: p.id, capabilityRevision: p.capability?.revision })))
      if (res.error) setError(res.error)
      router.refresh()
    })
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <Badge variant="outline" className="mr-1.5 text-xs">{RECORD_CHANGE_LABELS.verify}</Badge>
            <span className="font-medium">{proposals.length} core features match the code</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{proposals.map((p) => p.subject).join(', ')}</p>
        </div>
        {canEdit && (
          <Button size="sm" disabled={isPending} onClick={confirm}>
            <Check className="mr-1 h-3.5 w-3.5" />{isPending ? 'Saving…' : `Confirm all ${proposals.length}`}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Show each one and its evidence</summary>
        <ul className="mt-1 divide-y divide-border border-l border-border pl-3">
          {proposals.map((p) => <ProposalRow key={p.id} proposal={p} canEdit={canEdit} />)}
        </ul>
      </details>
    </li>
  )
}

function ProposalRow({ proposal: p, canEdit }: { proposal: RecordProposal; canEdit: boolean }) {
  const id = useId()
  const router = useRouter()
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view')
  const [error, setError] = useState('')
  const [reason, setReason] = useState('')
  const [specId, setSpecId] = useState(p.spec?.id ?? '')
  const [isPending, startTransition] = useTransition()

  const hasText = p.kind === 'add' || p.kind === 'improve' || p.kind === 'update'
  const hasSummary = p.kind === 'improve' || p.kind === 'remove'
  const chooseSpec = (p.kind === 'add' || p.kind === 'improve') && p.workItems.length === 1 && (p.linkedSpecs?.length ?? 0) > 1 && !p.spec
  const start = {
    title: p.title ?? p.capability?.title ?? p.workItems[0]?.title ?? '',
    description: p.description ?? p.capability?.description ?? '',
    area: p.area ?? p.capability?.area ?? '',
    summary: p.summary ?? '',
  }
  const [text, setText] = useState(start)

  const decide = (decision: Omit<RecordDecision, 'proposalId'>) =>
    startTransition(async () => {
      setError('')
      const res = await decideRecordProposalAction(p.assetId, { proposalId: p.id, ...decision })
      if (res.error) setError(res.error)
      // Also after an error: the core feature may read differently now.
      router.refresh()
    })
  const accept = (edited: boolean) => {
    // Only what was changed here, so an untouched field keeps the current text.
    const edits = edited
      ? Object.fromEntries((Object.keys(start) as (keyof typeof start)[]).filter((k) => text[k] !== start[k]).map((k) => [k, text[k]]))
      : {}
    decide({
      decision: 'accept',
      edits: { ...edits, ...(chooseSpec ? { specId } : {}) },
      // The text shown above is what is being agreed to.
      capabilityRevision: p.capability?.revision,
    })
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <Badge variant="outline" className="mr-1.5 text-xs">{RECORD_CHANGE_LABELS[p.kind]}</Badge>
            <span className="font-medium">{p.subject}</span>
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              {p.proposedByKind === 'agent' && <Bot className="h-3 w-3" />}
              Proposed by {p.proposedByKind === 'agent' ? `an agent${p.proposedBy ? ` for ${p.proposedBy}` : ''}` : p.proposedBy ?? 'someone'}
            </span>
            <span>· {formatDateShort(p.createdAt)}</span>
            {p.codePlan && <span>· <Link className="underline" href={`/plans/${p.codePlan.id}`}>{p.codePlan.title}</Link></span>}
            {p.spec && <span>· <Link className="underline" href={`/specs/${p.spec.id}`}>{p.spec.title}{p.spec.version ? ` v${p.spec.version}` : ''}</Link></span>}
          </p>
        </div>
        {canEdit && mode === 'view' && (
          <div className="flex shrink-0 gap-1.5">
            <Button size="sm" disabled={isPending || (chooseSpec && !specId)} onClick={() => accept(false)}>
              <Check className="mr-1 h-3.5 w-3.5" />Accept
            </Button>
            {(hasText || hasSummary) && (
              <Button size="sm" variant="outline" disabled={isPending} onClick={() => { setText(start); setMode('edit') }}>
                <Pencil className="mr-1 h-3.5 w-3.5" />Edit
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={isPending} onClick={() => setMode('reject')}>
              <X className="mr-1 h-3.5 w-3.5" />Reject
            </Button>
          </div>
        )}
      </div>

      {p.capabilityChanged && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <p className="font-medium">&ldquo;{p.capability!.title}&rdquo; changed after this was proposed. It now reads:</p>
          <div className="prose prose-sm mt-1 max-w-none dark:prose-invert">
            <MarkdownContent>{p.capability!.description || '(no description)'}</MarkdownContent>
          </div>
        </div>
      )}

      {mode !== 'edit' && <ProposedText proposal={p} />}

      {p.workItems.length > 0 && (
        <p className="text-xs text-muted-foreground">
          From {p.workItems.map((w, i) => (
            <span key={w.id}>{i > 0 && ', '}<Link className="underline" href={`/work-items?item=${w.id}`}>{w.title}</Link>{w.status !== 'resolved' && ' (not resolved yet)'}</span>
          ))}
        </p>
      )}
      <Evidence proposal={p} />

      {canEdit && chooseSpec && mode !== 'reject' && (
        <div className="max-w-sm space-y-1.5">
          <Label htmlFor={`${id}-spec`}>Spec it delivered</Label>
          <select id={`${id}-spec`} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={specId} onChange={(e) => setSpecId(e.target.value)}>
            <option value="">Choose a spec</option>
            {p.linkedSpecs!.map((s) => <option key={s.id} value={s.id}>{s.title} · v{s.version}</option>)}
          </select>
        </div>
      )}

      {mode === 'edit' && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); accept(true) }}>
          {hasText && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-title`}>Title</Label>
                <Input id={`${id}-title`} required maxLength={500} value={text.title} onChange={(e) => setText({ ...text, title: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-area`}>Area</Label>
                <Input id={`${id}-area`} maxLength={500} value={text.area} onChange={(e) => setText({ ...text, area: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-desc`}>Description (markdown)</Label>
                <Textarea id={`${id}-desc`} rows={5} value={text.description} onChange={(e) => setText({ ...text, description: e.target.value })} />
              </div>
            </>
          )}
          {hasSummary && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-summary`}>{p.kind === 'remove' ? 'Why it was removed' : 'What it added, in one line'}</Label>
              <Input id={`${id}-summary`} required maxLength={500} value={text.summary} onChange={(e) => setText({ ...text, summary: e.target.value })} />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setMode('view')}>Cancel</Button>
            <Button type="submit" size="sm" disabled={isPending || (chooseSpec && !specId)}>{isPending ? 'Saving…' : 'Accept with edits'}</Button>
          </div>
        </form>
      )}
      {mode === 'reject' && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); decide({ decision: 'reject', reason }) }}>
          <Label htmlFor={`${id}-reason`}>Why not? It won&apos;t be proposed again unless the code changes.</Label>
          <Input id={`${id}-reason`} required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setMode('view')}>Cancel</Button>
            <Button type="submit" size="sm" disabled={isPending}>{isPending ? 'Saving…' : 'Reject'}</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </li>
  )
}

/** What would be written, beside what is there now when it replaces something. */
function ProposedText({ proposal: p }: { proposal: RecordProposal }) {
  const renames = !!p.title && !!p.capability && p.title !== p.capability.title
  const replaces = !!p.capability?.description && p.description !== undefined && p.description !== p.capability.description
  if (!p.summary && !p.description && !renames && p.area === undefined) return null
  return (
    <div className="space-y-2 text-sm">
      {p.summary && <p>{p.summary}</p>}
      {renames && <p><span className="text-muted-foreground">New title:</span> {p.title}</p>}
      {p.area !== undefined && p.area !== (p.capability?.area ?? '') && <p><span className="text-muted-foreground">Area:</span> {p.area || 'none'}</p>}
      {p.description && (
        <div className={replaces ? 'grid gap-2 md:grid-cols-2' : undefined}>
          {replaces && !p.capabilityChanged && <TextBox label="Now" text={p.capability!.description} />}
          <TextBox label={replaces ? 'Proposed' : undefined} text={p.description} />
        </div>
      )}
    </div>
  )
}

function TextBox({ label, text }: { label?: string; text: string }) {
  return (
    <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
      {label && <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>}
      <div className="prose prose-sm max-w-none dark:prose-invert"><MarkdownContent>{text}</MarkdownContent></div>
    </div>
  )
}

function Evidence({ proposal: { evidence } }: { proposal: RecordProposal }) {
  const { note, files, commit } = evidence
  if (!note && !files?.length && !commit) return null
  return (
    <div className="text-xs text-muted-foreground">
      {note && <p>{note}</p>}
      {(commit || !!files?.length) && (
        <p className="break-words">
          {commit && <>Read at <code>{commit.slice(0, 12)}</code></>}{commit && !!files?.length && ': '}
          {files?.map((f, i) => <span key={f}>{i > 0 && ', '}<code>{f}</code></span>)}
        </p>
      )}
    </div>
  )
}
