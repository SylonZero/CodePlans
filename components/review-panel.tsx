'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Check, CircleDashed, ClipboardCheck, History, MessageSquare, X, XCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { timeAgo } from '@/components/comments-panel'
import { MarkdownContent } from '@/components/markdown-content'
import { AgentBadge, AgentGlyph, RatifiedBadge } from '@/components/agent-badge'
import { addReviewersAction, decideReviewAction, removeReviewerAction, requestReviewAction, withdrawReviewAction } from '@/app/(dashboard)/collab-actions'
import type { DecisionView, ReviewSummary, ReviewView, ParticipantView } from '@/lib/db/reviews'
import type { ReviewReason, ReviewState } from '@/lib/db/schema.sqlite'

export const REASON_LABELS: Record<ReviewReason, string> = {
  architect: 'Architect', code_owner: 'Code owner', eng_manager: 'Eng manager', requested: 'Requested', self: 'Self-review',
}

export const REVIEW_STATE_LABELS: Record<ReviewState, string> = {
  open: 'In review', changes_requested: 'Changes requested', approved: 'Approved', withdrawn: 'Withdrawn', stale: 'Approval outdated',
}

export const REVIEW_STATE_STYLES: Record<ReviewState, string> = {
  open: 'bg-chart-2/20 text-chart-2',
  changes_requested: 'bg-destructive/20 text-destructive',
  approved: 'bg-chart-1/20 text-chart-1',
  withdrawn: 'bg-muted text-muted-foreground',
  stale: 'bg-warning/20 text-warning',
}

/** One-line review status for headers and lists. */
export function ReviewStatusBadge({ summary }: { summary: Pick<ReviewSummary, 'current' | 'approvedNow' | 'lastApprovedVersion' | 'currentVersion'> & Partial<Pick<ReviewSummary, 'approval'>> }) {
  if (summary.current) return <Badge variant="secondary" className={REVIEW_STATE_STYLES[summary.current.state]}>{REVIEW_STATE_LABELS[summary.current.state]}</Badge>
  if (summary.approvedNow) return <ApprovedChip approval={summary.approval ?? null} />
  if (summary.lastApprovedVersion) return <Badge variant="secondary" className={REVIEW_STATE_STYLES.stale}>Changed since v{summary.lastApprovedVersion} approval</Badge>
  return <Badge variant="secondary" className="bg-muted text-muted-foreground">Not reviewed</Badge>
}

/** "Approved", with the agent glyph when an approval it rests on was agent-recorded. */
export function ApprovedChip({ approval, className }: { approval: ReviewSummary['approval'] | null; className?: string }) {
  return <Badge variant="secondary" className={cn('gap-1', REVIEW_STATE_STYLES.approved, className)}>
    Approved{approval?.ratified ? ' (ratified)' : ''}
    {approval?.agentRecorded && <AgentGlyph detail={approval.detail} />}
  </Badge>
}

/** How a decision arrived: badges for agent-recorded and ratified ones, and the channel and lens it came through when recorded. */
function Provenance({ via, keyName, at, channel, lens, ratified, note }: { via: 'user' | 'agent' | null; keyName: string | null; at: string | null; channel?: string | null; lens?: { name: string } | null; ratified: boolean; note: string | null }) {
  return <>
    {via === 'agent' && <AgentBadge keyName={keyName} at={at} />}
    {channel && <span className="text-[10px] text-muted-foreground">via {channel}</span>}
    {lens && <span className="text-[10px] text-muted-foreground">lens: {lens.name}</span>}
    {ratified && <RatifiedBadge note={note} />}
  </>
}

const DECISION_WORDS: Record<DecisionView['decision'], string> = { approved: 'Approved', changes_requested: 'Requested changes', commented: 'Commented', pending: 'Pending' }

/** Every decision recorded on a review, oldest first, each with its channel. */
function DecisionHistory({ decisions }: { decisions: DecisionView[] }) {
  if (!decisions.length) return null
  return <details className="text-sm">
    <summary className="flex cursor-pointer items-center gap-1.5 text-muted-foreground hover:text-foreground"><History className="h-3.5 w-3.5" />Decision history ({decisions.length})</summary>
    <ul className="mt-2 space-y-1.5">
      {decisions.map((d) => <li key={d.id} className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{d.name}</span>
        <span className="text-muted-foreground">{DECISION_WORDS[d.decision]}{d.version ? ` v${d.version}` : ''} · {timeAgo(d.decidedAt)}{d.via === 'user' ? ' · in the app' : ''}</span>
        <Provenance via={d.via} keyName={d.viaKeyName} at={d.decidedAt} channel={d.viaChannel} lens={d.viaLens} ratified={d.ratified} note={d.ratificationNote} />
        {d.ratified && d.ratificationNote && <span className="w-full pl-1 text-xs text-muted-foreground">Ratification note: {d.ratificationNote}</span>}
      </li>)}
    </ul>
  </details>
}

function Decision({ p }: { p: ParticipantView }) {
  if (p.decision === 'pending' || p.outdated) {
    return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <CircleDashed className="h-3.5 w-3.5" />
      {p.outdated ? `${p.decision === 'approved' ? 'Approved' : p.decision === 'changes_requested' ? 'Requested changes on' : 'Commented on'} v${p.decidedAtVersion} · needs another look` : 'Pending'}
    </span>
  }
  if (p.decision === 'approved') return <span className="inline-flex items-center gap-1 text-xs text-chart-1"><Check className="h-3.5 w-3.5" />Approved v{p.decidedAtVersion}</span>
  if (p.decision === 'changes_requested') return <span className="inline-flex items-center gap-1 text-xs text-destructive"><XCircle className="h-3.5 w-3.5" />Changes requested</span>
  return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><MessageSquare className="h-3.5 w-3.5" />Commented</span>
}

function useRun(path: string) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError('')
    start(async () => {
      const r = await fn()
      if (!r.ok) setError(r.error ?? 'Failed')
      else { after?.(); router.refresh() }
    })
  }
  return { pending, error, run, path }
}

function CurrentReview({ review, summary, currentUserId, path }: { review: ReviewView; summary: ReviewSummary; currentUserId: string; path: string }) {
  const { pending, error, run } = useRun(path)
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState('')
  const [confirmWithdraw, setConfirmWithdraw] = useState(false)
  const me = review.participants.find((p) => p.userId === currentUserId)
  // A review keeps at least one reviewer, and in a guided or gated workflow the
  // reviewers a responsibility made required stay (the server enforces both).
  const removable = (p: ReviewView['participants'][number]) => review.participants.length > 1
    && !(summary.workflowLevel !== 'open' && p.required && p.reason !== 'requested')
  const addable = summary.audience.filter((u) => !review.participants.some((p) => p.userId === u.id) && u.id !== review.requestedById)
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">
      Requested by {review.requestedByName ?? 'someone'}{review.requestedVia === 'agent' ? ' via agent' : ''} {timeAgo(review.requestedAt)} on v{review.subjectVersion}
      {summary.currentVersion !== review.subjectVersion ? ` · now at v${summary.currentVersion}` : ''}
      {review.dueAt ? ` · due ${review.dueAt}` : ''}
    </p>
    {review.requestedVia === 'agent' && <p className="-mt-3"><AgentBadge keyName={review.requestedViaKeyName} at={review.requestedAt} /></p>}
    {review.note && <MarkdownContent compact className="rounded-md bg-muted/50 px-3 py-2">{review.note}</MarkdownContent>}
    <ul className="divide-y rounded-md border">
      {review.participants.map((p) => <li key={p.userId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className="font-medium">{p.name}</span>
        <Badge variant="outline" className="h-5 px-1.5 text-[10px]">{REASON_LABELS[p.reason]}</Badge>
        {p.required && <span className="text-[10px] uppercase tracking-wide text-muted-foreground">required</span>}
        <span className="ml-auto flex items-center gap-1.5">
          {p.decision !== 'pending' && !p.outdated && <Provenance via={p.decidedVia} keyName={p.decidedViaKeyName} at={p.decidedAt} channel={p.decidedViaChannel} lens={p.decidedViaLens} ratified={p.ratified} note={p.ratificationNote} />}
          <Decision p={p} />
        </span>
        {summary.viewer.canManage && p.decision === 'pending' && removable(p) && <button type="button" aria-label={`Remove ${p.name}`} disabled={pending}
          className="text-muted-foreground hover:text-foreground" onClick={() => run(() => removeReviewerAction(review.id, p.userId, path))}><X className="h-3.5 w-3.5" /></button>}
      </li>)}
    </ul>
    <DecisionHistory decisions={review.decisions} />
    {me && <div className="space-y-2 rounded-md border border-accent/40 bg-accent/5 p-3">
      <p className="text-sm font-medium">Your review{me.outdated ? ' — the content changed since your last decision' : ''}</p>
      <textarea aria-label="Review note" value={note} onChange={(e) => setNote(e.target.value)} rows={2}
        placeholder="Optional note (required when requesting changes)"
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending} onClick={() => run(() => decideReviewAction(review.id, 'approved', note || undefined, path), () => setNote(''))}><Check className="mr-1.5 h-4 w-4" />Approve v{summary.currentVersion}</Button>
        <Button size="sm" variant="outline" disabled={pending || !note.trim()} onClick={() => run(() => decideReviewAction(review.id, 'changes_requested', note, path), () => setNote(''))}>Request changes</Button>
        <Button size="sm" variant="ghost" disabled={pending || !note.trim()} onClick={() => run(() => decideReviewAction(review.id, 'commented', note, path), () => setNote(''))}>Comment only</Button>
      </div>
    </div>}
    {summary.viewer.canManage && <div className="flex flex-wrap items-center gap-2">
      {addable.length > 0 && <>
        <Select value={adding} onValueChange={setAdding}>
          <SelectTrigger className="h-8 w-[200px]" aria-label="Add reviewer"><SelectValue placeholder="Add a reviewer" /></SelectTrigger>
          <SelectContent>{addable.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}</SelectContent>
        </Select>
        <Button size="sm" variant="outline" disabled={!adding || pending} onClick={() => run(() => addReviewersAction(review.id, [{ userId: adding }], path), () => setAdding(''))}>Add</Button>
      </>}
      {confirmWithdraw
        ? <span className="ml-auto flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Withdraw this review? Decisions so far are kept in its history.</span>
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => run(() => withdrawReviewAction(review.id, path), () => setConfirmWithdraw(false))}>Withdraw</Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirmWithdraw(false)}>Cancel</Button>
        </span>
        : <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground" disabled={pending} onClick={() => setConfirmWithdraw(true)}>Withdraw review</Button>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

function RequestForm({ summary, path }: { summary: ReviewSummary; path: string }) {
  const { pending, error, run } = useRun(path)
  const guided = summary.workflowLevel !== 'open'
  const [chosen, setChosen] = useState<Record<string, { on: boolean; required: boolean }>>(
    Object.fromEntries(summary.suggestions.map((s) => [s.userId, { on: true, required: s.required }])),
  )
  const [extra, setExtra] = useState('')
  const [note, setNote] = useState('')
  const [due, setDue] = useState('')
  const extras = Object.keys(chosen).filter((id) => !summary.suggestions.some((s) => s.userId === id))
  const others = summary.audience.filter((u) => !(u.id in chosen))
  const selected = Object.entries(chosen).filter(([, v]) => v.on)
  // Nobody else can see the product: the requester reviews their own work.
  const selfReview = summary.viewer.alone

  return <div className="space-y-3">
    {selfReview
      ? <p className="text-sm text-muted-foreground">You&apos;re the only member who can see this product, so you&apos;ll review it yourself. Invite teammates to have someone else review it.</p>
      : summary.suggestions.length > 0
        ? <p className="text-sm text-muted-foreground">{guided ? `This product uses a ${summary.workflowLevel} workflow, so these reviewers are always included.` : 'Suggested from responsibilities:'}</p>
        : <p className="text-sm text-muted-foreground">No architect or code owner is assigned for this yet. Choose reviewers below.</p>}
    <ul className="space-y-1.5">
      {summary.suggestions.map((s) => <li key={s.userId} className="flex flex-wrap items-center gap-2 text-sm">
        <input type="checkbox" aria-label={`Include ${s.name}`} checked={chosen[s.userId]?.on ?? false} disabled={guided}
          onChange={(e) => setChosen((c) => ({ ...c, [s.userId]: { ...c[s.userId], on: e.target.checked } }))} />
        <span className="font-medium">{s.name}</span>
        <span className="text-xs text-muted-foreground">{s.detail}</span>
        <label className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <input type="checkbox" checked={chosen[s.userId]?.required ?? false} disabled={guided && s.required}
            onChange={(e) => setChosen((c) => ({ ...c, [s.userId]: { ...c[s.userId], required: e.target.checked } }))} />required
        </label>
      </li>)}
      {extras.map((id) => <li key={id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" aria-label="Include" checked={chosen[id].on} onChange={(e) => setChosen((c) => ({ ...c, [id]: { ...c[id], on: e.target.checked } }))} />
        <span className="font-medium">{summary.audience.find((u) => u.id === id)?.name}</span>
        <span className="text-xs text-muted-foreground">Requested</span>
        <label className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <input type="checkbox" checked={chosen[id].required} onChange={(e) => setChosen((c) => ({ ...c, [id]: { ...c[id], required: e.target.checked } }))} />required
        </label>
      </li>)}
    </ul>
    {others.length > 0 && <div className="flex gap-2">
      <Select value={extra} onValueChange={setExtra}>
        <SelectTrigger className="h-8 w-[220px]" aria-label="Another reviewer"><SelectValue placeholder="Add someone else" /></SelectTrigger>
        <SelectContent>{others.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}</SelectContent>
      </Select>
      <Button size="sm" variant="outline" disabled={!extra} onClick={() => { setChosen((c) => ({ ...c, [extra]: { on: true, required: false } })); setExtra('') }}>Add</Button>
    </div>}
    <div className="grid gap-2 sm:grid-cols-[1fr_160px]">
      <Input aria-label="Note to reviewers" placeholder="Note to reviewers (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <Input aria-label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
    </div>
    <Button disabled={pending || (selected.length === 0 && !selfReview)} onClick={() => run(() => requestReviewAction({
      subjectType: summary.subjectType, subjectId: summary.subjectId,
      reviewers: selected.map(([userId, v]) => ({ userId, required: v.required })),
      note: note || undefined, dueAt: due || undefined,
    }, path))}>
      <ClipboardCheck className="mr-2 h-4 w-4" />Request review of v{summary.currentVersion}
    </Button>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

export function ReviewPanel({ summary, currentUserId, path, noun }: { summary: ReviewSummary; currentUserId: string; path: string; noun: 'spec' | 'plan' }) {
  const [requesting, setRequesting] = useState(false)
  // The spec action bar's "Request review" opens the form here.
  useEffect(() => {
    function onRequest() {
      setRequesting(true)
      requestAnimationFrame(() => document.getElementById('review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    }
    window.addEventListener('review:request', onRequest)
    // Arriving from a block on another tab (e.g. Tasks): open the request form.
    if (window.location.hash === '#request-review') onRequest()
    return () => window.removeEventListener('review:request', onRequest)
  }, [])
  const current = summary.current
  return <section id="review" className="space-y-4 rounded-lg border bg-card p-5">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="flex items-center gap-2 font-semibold"><ClipboardCheck className="h-4 w-4" />Review</h2>
      <ReviewStatusBadge summary={summary} />
      {(current?.retroactive || (!current && summary.approval?.retroactive)) && <Badge variant="outline" className="h-5 px-1.5 text-[10px]"
        title="Opened after the work had started or was delivered: the approval was recorded after the fact.">Retroactive</Badge>}
      <span className="ml-auto text-xs text-muted-foreground">{summary.workflowLevel === 'open' ? 'Open' : summary.workflowLevel === 'guided' ? 'Guided' : 'Gated'} workflow</span>
    </div>

    {current && <CurrentReview review={current} summary={summary} currentUserId={currentUserId} path={path} />}

    {!current && <>
      <p className="text-sm text-muted-foreground">
        {summary.approvedNow
          ? `v${summary.lastApprovedVersion} was approved and still covers this ${noun}'s current content.`
          : summary.lastApprovedVersion
            ? `Last approved at v${summary.lastApprovedVersion}. The content has changed since, so that approval no longer covers v${summary.currentVersion}.`
            : `This ${noun} hasn't been reviewed.`}
      </p>
      {summary.viewer.canRequest && (requesting
        ? <RequestForm summary={summary} path={path} />
        : <Button variant="outline" onClick={() => setRequesting(true)}>Request review</Button>)}
    </>}

    {summary.history.length > 0 && <details>
      <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Earlier reviews ({summary.history.length})</summary>
      <ul className="mt-2 space-y-1 text-sm">
        {summary.history.map((r) => <li key={r.id} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className={cn('h-5 px-1.5 text-[10px]', REVIEW_STATE_STYLES[r.state])}>{REVIEW_STATE_LABELS[r.state]}</Badge>
            {r.retroactive && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">Retroactive</Badge>}
            <span className="text-muted-foreground">
              {r.approvedVersion ? `v${r.approvedVersion} approved` : `requested on v${r.subjectVersion}`} · {r.participants.map((p) => p.name).join(', ')} · {timeAgo(r.closedAt ?? r.requestedAt)}
              {r.state === 'withdrawn' && r.closedVia === 'agent' ? ' · withdrawn via agent' : ''}
            </span>
            {r.agentInvolved && <AgentBadge keyName={r.requestedVia === 'agent' ? r.requestedViaKeyName : null} />}
          </div>
          <div className="pl-2"><DecisionHistory decisions={r.decisions} /></div>
        </li>)}
      </ul>
    </details>}
  </section>
}
