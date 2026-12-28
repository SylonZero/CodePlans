import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm'
import { db } from './index'
import {
  assetCapabilities, assetCapabilityDeliveries, assetDependencies, assets, codePlanAssets, codePlans, products, recordProposals, releaseAssets, releases, reviewParticipants, reviews,
  specLinks, specRevisions, specs, syncLog, workItemCodePlans, workItems,
} from './schema'
import { productAccessWhere, getTasks, getOwnedAssets, type OwnedAsset } from './queries'
import { planProgress, planTaskRows } from './plan-tasks'
import { getUserResponsibilities } from './responsibilities'
import { canRatify, listOpenReviews, personallyEditedSpecs, type ReviewListRow } from './reviews'
import { OPEN_STATES, isApprovedNow, lastApprovedVersion, planDeliveryState, specDeliveries, subjectReviewInfo, type DeliveryState, type SubjectReviewState } from './review-state'
import { getProductRole } from './authz'
import { AGENT_DECISIONS_BLOCKED, getAgentDecisions, getWorkflowLevel } from './workflow'
import { dueState, effortOf, orderQueue, rankScore, rankWhy, sectionFor, REVIEW_SECTIONS, SECTION_LABELS, type ReviewSection, type Severity } from '@/lib/review-rank'
import { paginate } from '@/lib/mcp/list-shape'
import { inboxHeadline, queueHeadline } from '@/lib/speakable'
import { activeDeferrals } from './deferrals'
import type { AgentDecisions, WorkflowLevel } from './schema.sqlite'
import { listNotifications } from './notifications'
import { getEvidenceGapsFor, EVIDENCE_GAP_LABELS } from './evidence-gaps'
import type { ReviewReason } from './schema.sqlite'

/**
 * My Work as an inbox. Three bands: Needs you (blocked on your action, each
 * with a verb), In flight (your current commitments), Watching (changes to
 * things you're responsible for). Every item says why it is here. State
 * items (reviews, tasks, triage, evidence gaps) are derived on each load;
 * event items (mentions, replies, assignments) come from stored notifications
 * and can be marked done or snoozed.
 */

export { LENS_LABELS, reasonLabel, type Lens } from '@/lib/my-work-labels'
import type { Lens } from '@/lib/my-work-labels'

export type InboxItem = {
  key: string
  kind: 'review' | 'changes_requested' | 'notification' | 'triage' | 'evidence_gap' | 'overdue_task' | 'record_proposals'
  verb: string
  title: string
  detail?: string
  url: string
  /** Why it's yours, e.g. "code owner · API Gateway", "mentioned". */
  reason: string
  productName?: string
  at?: string
  urgent?: boolean
  notificationId?: string
  /** Lenses that surface this item first; others still show it. */
  lenses: Lens[]
  /** Review items: the review queue's section and overall rank (see get_review_queue). */
  section?: ReviewSection
  rank?: number
  /** One plain spoken sentence for voice clients. */
  headline?: string
  /** When the item last changed (the subject's updatedAt), where known. */
  changedAt?: string
  /** Set by get_my_work when a `since` timestamp is passed: created after it, or changed after it. */
  isNew?: boolean
  isChanged?: boolean
}

export type TaskGroup = {
  planId: string
  planTitle: string
  productName: string
  tasks: { id: string; title: string; status: string; priority: string; endDate: string | null; overdue: boolean }[]
  specs: { id: string; title: string; version: number; approvedVersion: number | null; approvedNow: boolean; changedSinceStart: boolean }[]
  prs: { assetName: string; prStatus: string; prUrl: string | null }[]
}

export type MyWork = {
  lenses: Lens[]
  defaultLens: Lens
  /** When this snapshot was taken; pass it back as `since` next session. */
  checkedAt?: string
  needsYou: InboxItem[]
  inFlight: {
    taskGroups: TaskGroup[]
    plans: { id: string; title: string; status: string; progress: number; deadline: string | null; atRisk: boolean; review: string | null }[]
    specs: { id: string; title: string; status: string; version: number; review: { approved: number; total: number; state: string } | null }[]
  }
  watching: InboxItem[]
  panels: {
    ownedAssets: OwnedAsset[]
    staleDeliveries: { capabilityId: string; title: string; assetId: string; assetName: string; specId: string; specTitle: string; pinned: number; approved: number }[]
    reviewQueue: { id: string; subjectType: string; subjectId: string; title: string; state: string; pending: number }[]
    coordination: { id: string; title: string; assets: number; repos: number; dependencies: number }[]
    unlinkedSpecs: { id: string; title: string; version: number }[]
    plansAtRisk: { id: string; title: string; deadline: string; openTasks: number; overdue: boolean }[]
    releaseReadiness: { id: string; name: string; status: string; openPlans: number; unstamped: number; productName: string }[]
    mergedNotShipped: { id: string; title: string; releaseName: string | null }[]
  }
}

const ACTION_NOTIFICATIONS = ['comment.mention', 'comment.reply', 'comment.created', 'work_item.assigned', 'task.assigned', 'review.stale', 'responsibility.assigned']
// Covered by derived review items, so not repeated in the lists (the bell still shows them).
const DERIVED_NOTIFICATIONS = ['review.requested', 'review.updated', 'review.changes_requested']

const VERBS: Record<string, string> = {
  'comment.mention': 'Reply', 'comment.reply': 'Reply', 'comment.created': 'Read', 'work_item.assigned': 'Pick up',
  'task.assigned': 'Pick up', 'review.stale': 'Re-review', 'responsibility.assigned': 'Acknowledge',
}

const LENS_FOR_REASON = (reason: string): Lens[] => {
  if (reason.startsWith('code_owner')) return ['code_owner']
  if (reason.startsWith('architect')) return ['architect']
  if (reason === 'eng_manager') return ['eng_manager']
  return ['developer']
}

/** Who the person is in these products: what they can see and what they're responsible for. */
async function workContext(userId: string, opts: { productId?: string }) {
  const visible = await db.select({ id: products.id, name: products.name }).from(products).where(await productAccessWhere(userId))
  const productIds = visible.map((p) => p.id).filter((id) => !opts.productId || id === opts.productId)
  const productName = new Map(visible.map((p) => [p.id, p.name]))
  const responsibilities = await getUserResponsibilities(userId, productIds)
  const emProducts = responsibilities.filter((r) => r.kind === 'eng_manager').map((r) => r.productId)
  const architectOf = responsibilities.filter((r) => r.kind === 'architect') as { kind: 'architect'; productId: string; area: string | null }[]
  const ownedAssetIds = responsibilities.filter((r) => r.kind === 'code_owner').map((r) => (r as { assetId: string }).assetId)
  const lenses: Lens[] = ['developer']
  if (ownedAssetIds.length) lenses.push('code_owner')
  if (architectOf.length) lenses.push('architect')
  if (emProducts.length) lenses.push('eng_manager')
  return { productIds, productName, emProducts, architectOf, ownedAssetIds, lenses, defaultLens: defaultLensOf(lenses) }
}
type WorkContext = Awaited<ReturnType<typeof workContext>>

const LENS_ORDER: Lens[] = ['developer', 'code_owner', 'architect', 'eng_manager']
const defaultLensOf = (lenses: Lens[]): Lens =>
  lenses.includes('eng_manager') ? 'eng_manager' : lenses.includes('architect') ? 'architect' : lenses.includes('code_owner') ? 'code_owner' : 'developer'

/** Products the person administers (org owners/admins, solo owners). */
async function administeredProducts(userId: string, productIds: string[]): Promise<string[]> {
  const out: string[] = []
  for (const id of productIds) if ((await getProductRole(userId, id)) === 'admin') out.push(id)
  return out
}

const lensesForReviewReason = (reason: string): Lens[] =>
  reason === 'architect' ? ['architect'] : reason === 'code_owner' ? ['code_owner'] : reason === 'eng_manager' ? ['eng_manager'] : ['developer']

/** A review waiting on the person, as My Work and the review queue both show it. */
function reviewInboxItem(r: ReviewListRow, userId: string, productName: Map<string, string>, today: string): InboxItem {
  const me = r.participants.find((p) => p.userId === userId)!
  const reason = (me.reason === 'requested' ? 'reviewer' : me.reason) as ReviewReason | 'reviewer'
  return {
    key: `review:${r.id}`, kind: 'review', verb: me.outdated ? 'Look again' : 'Review', title: r.subjectTitle,
    detail: `${r.subjectType === 'spec' ? 'Spec' : 'Plan'} · requested by ${r.requestedByName ?? 'someone'}${me.required ? ' · required' : ''}${r.dueAt ? ` · due ${r.dueAt}` : ''}`,
    url: `${r.subjectType === 'spec' ? '/specs' : '/plans'}/${r.subjectId}#review`, reason, productName: productName.get(r.productId), at: r.requestedAt,
    urgent: !!r.dueAt && r.dueAt <= today, lenses: lensesForReviewReason(reason),
  }
}

/** Parse an optional `since` timestamp; throws a speakable error on bad input. */
function parseSince(since: string | undefined): number | null {
  if (since === undefined) return null
  const ms = Date.parse(since)
  if (Number.isNaN(ms)) throw new Error('since must be an ISO timestamp, e.g. 2026-12-16T08:00:00Z')
  return ms
}

export async function getMyWork(userId: string, opts: { productId?: string; since?: string } = {}): Promise<MyWork> {
  const sinceMs = parseSince(opts.since)
  const ctx = await workContext(userId, opts)
  const { productIds, productName, emProducts, architectOf, ownedAssetIds, lenses, defaultLens } = ctx
  const today = new Date().toISOString().slice(0, 10)

  const needsYou: InboxItem[] = []

  // Reviews waiting on me, placed where the review queue puts them so both surfaces agree.
  const awaiting = await listOpenReviews(userId, { productIds, awaitingUserId: userId })
  const queue = new Map((await buildReviewQueue(userId, ctx, awaiting)).map((q) => [q.key, q]))
  for (const r of awaiting) {
    const item = reviewInboxItem(r, userId, productName, today)
    const q = queue.get(item.key)
    needsYou.push(q ? { ...item, verb: q.verb, section: q.section, rank: q.rank, urgent: item.urgent || q.section === 'blocking', changedAt: q.updatedAt } : item)
  }

  // Changes requested on things I asked to have reviewed or authored, by any
  // reviewer: an optional reviewer's request doesn't change the review's state,
  // but it still needs an answer.
  const openReviews = productIds.length ? await listOpenReviews(userId, { productIds }) : []
  for (const r of openReviews) {
    const askers = r.participants.filter((p) => p.decision === 'changes_requested' && !p.outdated)
    if (!askers.length) continue
    const subject = r.subjectType === 'spec'
      ? await db.query.specs.findFirst({ where: eq(specs.id, r.subjectId) }).then((s) => s && { title: s.title, owner: s.createdById })
      : await db.query.codePlans.findFirst({ where: eq(codePlans.id, r.subjectId) }).then((p) => p && { title: p.title, owner: p.ownerId ?? p.creatorId })
    if (!subject || (r.requestedById !== userId && subject.owner !== userId)) continue
    const optional = askers.every((p) => !p.required)
    const askedAt = askers.map((p) => p.decidedAt).filter((x): x is string => !!x).sort().pop()
    needsYou.push({ key: `changes:${r.id}`, kind: 'changes_requested', verb: 'Address feedback', title: subject.title,
      detail: `Changes requested by ${askers.map((p) => p.name).join(', ')}${optional ? ` (optional reviewer${askers.length === 1 ? '' : 's'})` : ''}`,
      url: `${r.subjectType === 'spec' ? '/specs' : '/plans'}/${r.subjectId}#review`, reason: r.requestedById === userId ? 'requester' : 'author',
      productName: productName.get(r.productId), at: askedAt, urgent: !optional, lenses: ['developer', 'architect'] })
  }

  // Event items: mentions, replies, assignments.
  const notes = (await listNotifications(userId, { limit: 100 })).filter((n) => !n.productId || productIds.includes(n.productId))
  for (const n of notes.filter((n) => ACTION_NOTIFICATIONS.includes(n.eventType) && !(n.eventType === 'review.stale' && n.reason !== 'requester'))) {
    needsYou.push({ key: `n:${n.id}`, kind: 'notification', verb: VERBS[n.eventType] ?? 'Open', title: n.title, detail: n.summary || undefined, url: n.url,
      reason: n.reason, productName: n.productId ? productName.get(n.productId) : undefined, at: n.createdAt.toISOString(), notificationId: n.id, lenses: LENS_FOR_REASON(n.reason) })
  }

  // Triage: open, unowned, unplanned work on my assets or products I manage.
  if ((ownedAssetIds.length || emProducts.length) && productIds.length) {
    const planned = new Set((await db.select({ id: workItemCodePlans.workItemId }).from(workItemCodePlans)).map((r) => r.id))
    const candidates = await db.select({ item: workItems, assetName: assets.name }).from(workItems).leftJoin(assets, eq(workItems.assetId, assets.id))
      .where(and(inArray(workItems.productId, productIds), eq(workItems.status, 'open'), isNull(workItems.ownerId), eq(workItems.externalDeleted, false)))
    for (const { item, assetName } of candidates) {
      if (planned.has(item.id)) continue
      const mine = item.assetId && ownedAssetIds.includes(item.assetId)
      const managed = emProducts.includes(item.productId)
      if (!mine && !managed) continue
      needsYou.push({ key: `triage:${item.id}`, kind: 'triage', verb: 'Triage', title: item.title,
        detail: `${item.type.replace('_', ' ')} · ${item.severity}${assetName ? ` · ${assetName}` : ''} · no owner or plan`, url: `/work-items?item=${item.id}`,
        reason: mine ? `code_owner:${assetName}` : 'eng_manager', productName: productName.get(item.productId), at: item.createdAt.toISOString(),
        changedAt: item.updatedAt.toISOString(), urgent: item.severity === 'critical' || item.severity === 'high', lenses: mine ? ['code_owner', 'eng_manager'] : ['eng_manager'] })
    }
  }

  // Proposed changes to the record of assets I own, one row per asset.
  const proposals = ownedAssetIds.length ? await db.select({ assetId: assets.id, assetName: assets.name, productId: assets.productId, at: recordProposals.createdAt })
    .from(recordProposals).innerJoin(assets, eq(recordProposals.assetId, assets.id))
    .where(and(inArray(recordProposals.assetId, ownedAssetIds), inArray(assets.productId, productIds), eq(recordProposals.status, 'pending')))
    .orderBy(desc(recordProposals.createdAt)) : []
  for (const newest of new Map([...proposals].reverse().map((p) => [p.assetId, p])).values()) {
    const n = proposals.filter((p) => p.assetId === newest.assetId).length
    needsYou.push({ key: `record:${newest.assetId}`, kind: 'record_proposals', verb: 'Decide', title: newest.assetName,
      detail: `${n} proposed change${n === 1 ? '' : 's'} to its record`, url: `/assets/${newest.assetId}?tab=record`,
      reason: `code_owner:${newest.assetName}`, productName: productName.get(newest.productId), at: newest.at.toISOString(), lenses: ['code_owner'] })
  }

  // Evidence gaps I'm responsible for.
  for (const { gap, reason } of await getEvidenceGapsFor(userId, productIds)) {
    needsYou.push({ key: `gap:${gap.key}`, kind: 'evidence_gap', verb: 'Add evidence', title: gap.title, detail: `${EVIDENCE_GAP_LABELS[gap.kind]} · ${gap.detail}`,
      url: gap.url, reason, productName: productName.get(gap.productId), lenses: LENS_FOR_REASON(reason) })
  }

  // My tasks, including overdue ones.
  const myTasks = (await getTasks(userId, { assigneeId: userId, productId: opts.productId }))
    .flatMap((t) => (t.status !== 'done' && t.planStatus === 'active' && t.planId ? [{ ...t, planId: t.planId, planTitle: t.planTitle ?? '' }] : []))
  const taskPlanIds = [...new Set(myTasks.map((t) => t.planId))]
  const planProduct = new Map((taskPlanIds.length ? await db.select({ id: codePlans.id, productId: codePlans.productId }).from(codePlans).where(inArray(codePlans.id, taskPlanIds)) : [])
    .map((p) => [p.id, productName.get(p.productId) ?? '']))
  for (const t of myTasks.filter((t) => t.endDate && t.endDate.slice(0, 10) < today)) {
    needsYou.push({ key: `overdue:${t.id}`, kind: 'overdue_task', verb: 'Overdue', title: t.title, detail: `${t.planTitle} · due ${t.endDate!.slice(0, 10)}`,
      url: `/plans/${t.planId}`, reason: 'assignee', productName: planProduct.get(t.planId), urgent: true, lenses: ['developer'] })
  }

  // ── In flight ──
  const taskGroups: TaskGroup[] = []
  for (const planId of taskPlanIds) {
    const tasks = myTasks.filter((t) => t.planId === planId)
    const [planSpecs, prs, activated] = await Promise.all([
      db.select({ spec: specs }).from(specLinks).innerJoin(specs, eq(specLinks.specId, specs.id))
        .where(and(eq(specLinks.targetType, 'code_plan'), eq(specLinks.targetId, planId), notInArray(specs.status, ['superseded']))),
      db.select({ assetName: assets.name, prStatus: codePlanAssets.prStatus, prUrl: codePlanAssets.prUrl }).from(codePlanAssets)
        .innerJoin(assets, eq(codePlanAssets.assetId, assets.id)).where(eq(codePlanAssets.codePlanId, planId)),
      db.select({ at: syncLog.createdAt }).from(syncLog).where(and(eq(syncLog.entityType, 'code_plan'), eq(syncLog.entityId, planId), eq(syncLog.event, 'activated')))
        .orderBy(desc(syncLog.createdAt)).limit(1),
    ])
    const startedAt = activated[0]?.at
    const specViews = []
    for (const { spec } of planSpecs) {
      const changed = startedAt ? (await db.select({ v: specRevisions.version }).from(specRevisions)
        .where(and(eq(specRevisions.specId, spec.id), gt(specRevisions.createdAt, startedAt))).limit(1)).length > 0 : false
      specViews.push({ id: spec.id, title: spec.title, version: spec.version, approvedVersion: await lastApprovedVersion('spec', spec.id),
        approvedNow: await isApprovedNow('spec', spec.id), changedSinceStart: changed })
    }
    taskGroups.push({
      planId, planTitle: tasks[0].planTitle, productName: planProduct.get(planId) ?? '',
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, endDate: t.endDate ?? null, overdue: !!t.endDate && t.endDate.slice(0, 10) < today })),
      specs: specViews, prs,
    })
  }

  const ownedPlans = productIds.length ? await db.select().from(codePlans)
    .where(and(inArray(codePlans.productId, productIds), eq(codePlans.ownerId, userId), inArray(codePlans.status, ['draft', 'active']))) : []
  const planStates = new Map((ownedPlans.length ? await db.select({ id: reviews.subjectId, state: reviews.state }).from(reviews)
    .where(and(eq(reviews.subjectType, 'code_plan'), inArray(reviews.subjectId, ownedPlans.map((p) => p.id)), inArray(reviews.state, OPEN_STATES))) : []).map((r) => [r.id, r.state]))
  const ownedProgress = await planProgress(ownedPlans.map((p) => p.id))
  const plans = []
  for (const p of ownedPlans) {
    const { taskCount, completedTaskCount: done } = ownedProgress.get(p.id)!
    const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
    plans.push({ id: p.id, title: p.title, status: p.status, progress: taskCount ? Math.round((done / taskCount) * 100) : 0, deadline: p.deadline,
      atRisk: !!p.deadline && p.deadline.slice(0, 10) <= soon && done < taskCount,
      review: planStates.get(p.id) ?? ((await isApprovedNow('code_plan', p.id)) ? 'approved' : null) })
  }

  const authoring = productIds.length ? await db.select().from(specs)
    .where(and(inArray(specs.productId, productIds), eq(specs.createdById, userId), inArray(specs.status, ['draft', 'in_review']))) : []
  const specItems = []
  for (const s of authoring) {
    const [open] = await db.select().from(reviews).where(and(eq(reviews.subjectType, 'spec'), eq(reviews.subjectId, s.id), inArray(reviews.state, OPEN_STATES))).limit(1)
    const parts = open ? await db.select().from(reviewParticipants).where(eq(reviewParticipants.reviewId, open.id)) : []
    specItems.push({ id: s.id, title: s.title, status: s.status, version: s.version,
      review: open ? { approved: parts.filter((p) => p.decision === 'approved' && (p.decidedAtVersion ?? 0) >= s.version).length, total: parts.length, state: open.state } : null })
  }

  // ── Watching ──
  const watching: InboxItem[] = notes
    .filter((n) => !ACTION_NOTIFICATIONS.includes(n.eventType) || (n.eventType === 'review.stale' && n.reason !== 'requester'))
    .filter((n) => !DERIVED_NOTIFICATIONS.includes(n.eventType))
    .slice(0, 25)
    .map((n) => ({ key: `n:${n.id}`, kind: 'notification' as const, verb: 'Open', title: n.title, detail: n.summary || undefined, url: n.url, reason: n.reason,
      productName: n.productId ? productName.get(n.productId) : undefined, at: n.createdAt.toISOString(), notificationId: n.id, lenses: LENS_FOR_REASON(n.reason) }))

  // With a `since` timestamp, mark each inbox row new (created after it) or
  // changed (existed before, moved after). Rows with no timestamp stay unmarked.
  const mark = (items: InboxItem[]): InboxItem[] => sinceMs === null ? items : items.map((item) => {
    const at = item.at ? Date.parse(item.at) : NaN
    const isNew = Number.isFinite(at) && at > sinceMs
    const changedAt = item.changedAt ? Date.parse(item.changedAt) : NaN
    const isChanged = !isNew && Number.isFinite(changedAt) && changedAt > sinceMs
    return { ...item, ...(isNew ? { isNew: true } : {}), ...(isChanged ? { isChanged: true } : {}) }
  })

  return {
    lenses, defaultLens, checkedAt: new Date().toISOString(),
    needsYou: mark(sortInbox(needsYou)).map((i) => ({ ...i, headline: inboxHeadline(i) })),
    inFlight: { taskGroups, plans, specs: specItems }, watching: mark(watching),
    panels: await lensPanels(userId, productIds, productName, { ownedAssetIds, architectOf, emProducts, opts }),
  }
}

function sortInbox(items: InboxItem[]) {
  const rank: Record<InboxItem['kind'], number> = { changes_requested: 0, review: 1, overdue_task: 2, notification: 3, record_proposals: 4, triage: 5, evidence_gap: 6 }
  return items.sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || rank[a.kind] - rank[b.kind]
    || (a.rank ?? Infinity) - (b.rank ?? Infinity) || (b.at ?? '').localeCompare(a.at ?? ''))
}

/** Open reviews in an architect's products and areas: the architect lens's review queue. */
async function architectReviews(userId: string, architectOf: { productId: string; area: string | null }[]) {
  const archProducts = [...new Set(architectOf.map((a) => a.productId))]
  if (!archProducts.length) return []
  const out: ReviewListRow[] = []
  for (const r of await listOpenReviews(userId, { productIds: archProducts })) {
    if (r.subjectType === 'spec') {
      const spec = await db.query.specs.findFirst({ where: eq(specs.id, r.subjectId) })
      const covers = architectOf.some((a) => a.productId === r.productId && (!a.area || a.area.toLowerCase() === (spec?.area ?? '').toLowerCase()))
      if (!covers) continue
    }
    out.push(r)
  }
  return out
}

async function lensPanels(userId: string, productIds: string[], productName: Map<string, string>, ctx: {
  ownedAssetIds: string[]; architectOf: { productId: string; area: string | null }[]; emProducts: string[]; opts: { productId?: string }
}): Promise<MyWork['panels']> {
  const panels: MyWork['panels'] = { ownedAssets: [], staleDeliveries: [], reviewQueue: [], coordination: [], unlinkedSpecs: [], plansAtRisk: [], releaseReadiness: [], mergedNotShipped: [] }
  const today = new Date().toISOString().slice(0, 10)

  // Code owner: my assets, and capabilities whose newest delivery of a spec is behind its approved version.
  if (ctx.ownedAssetIds.length) {
    panels.ownedAssets = await getOwnedAssets(userId, { productId: ctx.opts.productId })
    const pinned = await db.select({
      capabilityId: assetCapabilities.id, title: assetCapabilities.title, assetId: assetCapabilities.assetId, assetName: assets.name,
      specId: specs.id, specTitle: specs.title, pinned: sql<number>`CAST(max(${assetCapabilityDeliveries.specVersion}) AS INTEGER)`,
    }).from(assetCapabilityDeliveries)
      .innerJoin(assetCapabilities, eq(assetCapabilityDeliveries.capabilityId, assetCapabilities.id))
      .innerJoin(assets, eq(assetCapabilities.assetId, assets.id)).innerJoin(specs, eq(assetCapabilityDeliveries.specId, specs.id))
      .where(and(inArray(assetCapabilities.assetId, ctx.ownedAssetIds), eq(assetCapabilities.status, 'active'), isNotNull(assetCapabilityDeliveries.specVersion)))
      .groupBy(assetCapabilities.id, assetCapabilities.title, assetCapabilities.assetId, assets.name, specs.id, specs.title)
    for (const row of pinned) {
      const approved = await lastApprovedVersion('spec', row.specId)
      if (approved !== null && row.pinned < approved) panels.staleDeliveries.push({ ...row, approved })
    }
  }

  // Architect: open reviews in my area, coordination-heavy plans, specs linked to nothing.
  const archProducts = [...new Set(ctx.architectOf.map((a) => a.productId))]
  if (archProducts.length) {
    for (const r of await architectReviews(userId, ctx.architectOf)) {
      panels.reviewQueue.push({ id: r.id, subjectType: r.subjectType, subjectId: r.subjectId, title: r.subjectTitle, state: r.state,
        pending: r.participants.filter((p) => p.decision === 'pending' || p.outdated).length })
    }
    const livePlans = await db.select().from(codePlans).where(and(inArray(codePlans.productId, archProducts), inArray(codePlans.status, ['draft', 'active'])))
    for (const p of livePlans) {
      const targets = await db.select({ id: assets.id, repo: assets.repositoryUrl }).from(codePlanAssets).innerJoin(assets, eq(codePlanAssets.assetId, assets.id))
        .where(eq(codePlanAssets.codePlanId, p.id))
      if (targets.length < 2) continue
      const ids = targets.map((t) => t.id)
      const deps = await db.select({ id: assetDependencies.id }).from(assetDependencies)
        .where(and(inArray(assetDependencies.sourceAssetId, ids), inArray(assetDependencies.targetAssetId, ids)))
      panels.coordination.push({ id: p.id, title: p.title, assets: targets.length, repos: new Set(targets.map((t) => t.repo ?? `asset:${t.id}`)).size, dependencies: deps.length })
    }
    panels.coordination.sort((a, b) => b.assets - a.assets || b.repos - a.repos || b.dependencies - a.dependencies).splice(6)
    const active = await db.select().from(specs).where(and(inArray(specs.productId, archProducts), eq(specs.status, 'active')))
    const linked = active.length ? new Set((await db.select({ id: specLinks.specId }).from(specLinks).where(inArray(specLinks.specId, active.map((s) => s.id)))).map((r) => r.id)) : new Set<string>()
    panels.unlinkedSpecs = active.filter((s) => !linked.has(s.id)).map((s) => ({ id: s.id, title: s.title, version: s.version }))
  }

  // Engineering manager: plans at risk, release readiness, merged but not shipped.
  if (ctx.emProducts.length) {
    const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
    const active = await db.select().from(codePlans).where(and(inArray(codePlans.productId, ctx.emProducts), eq(codePlans.status, 'active')))
    const activeProgress = await planProgress(active.map((p) => p.id))
    for (const p of active) {
      const { taskCount, completedTaskCount } = activeProgress.get(p.id)!
      const open = taskCount - completedTaskCount
      if (p.deadline && p.deadline.slice(0, 10) <= soon && open > 0) {
        panels.plansAtRisk.push({ id: p.id, title: p.title, deadline: p.deadline.slice(0, 10), openTasks: open, overdue: p.deadline.slice(0, 10) < today })
      }
      const prs = await db.select({ prStatus: codePlanAssets.prStatus }).from(codePlanAssets).where(eq(codePlanAssets.codePlanId, p.id))
      const release = p.releaseId ? await db.query.releases.findFirst({ where: eq(releases.id, p.releaseId) }) : null
      if (prs.length && prs.every((r) => r.prStatus === 'merged') && release?.status !== 'shipped') {
        panels.mergedNotShipped.push({ id: p.id, title: p.title, releaseName: release?.name ?? null })
      }
    }
    const completed = await db.select().from(codePlans).where(and(inArray(codePlans.productId, ctx.emProducts), eq(codePlans.status, 'completed')))
    for (const p of completed) {
      const release = p.releaseId ? await db.query.releases.findFirst({ where: eq(releases.id, p.releaseId) }) : null
      if (release?.status !== 'shipped') panels.mergedNotShipped.push({ id: p.id, title: p.title, releaseName: release?.name ?? null })
    }
    const upcoming = await db.select().from(releases).where(and(inArray(releases.productId, ctx.emProducts), inArray(releases.status, ['planned', 'in_progress'])))
    for (const r of upcoming) {
      const [plansIn, stamps] = await Promise.all([
        db.select({ status: codePlans.status }).from(codePlans).where(eq(codePlans.releaseId, r.id)),
        db.select({ version: releaseAssets.version }).from(releaseAssets).where(eq(releaseAssets.releaseId, r.id)),
      ])
      panels.releaseReadiness.push({ id: r.id, name: r.name, status: r.status, productName: productName.get(r.productId) ?? '',
        openPlans: plansIn.filter((p) => p.status !== 'completed' && p.status !== 'cancelled').length, unstamped: stamps.filter((s) => !s.version).length })
    }
  }
  return panels
}

// ── Review queue ─────────────────────────────────────────────────────────────

export type ReviewQueueRow = {
  key: string
  subjectType: 'spec' | 'code_plan'
  subjectId: string
  title: string
  productId: string
  product: string
  section: ReviewSection
  verb: string
  reason: string
  lenses: Lens[]
  rank: number
  why: string[]
  effort: 'small' | 'medium' | 'large'
  /** Set when this row travels with a plan and its specs (specs first, then the plan). */
  bundleId: string | null
  /** Other bundles that also include this spec; it is listed once, in bundleId. */
  alsoInBundles: string[]
  reviewId: string | null
  reviewState: SubjectReviewState
  requestedVia: 'user' | 'agent' | null
  agentInvolved: boolean
  version: number
  deliveryState: DeliveryState
  versionsBehind: number | null
  required: boolean
  dueAt: string | null
  /** Other required reviewers whose approval the review still needs. */
  waitingOn: string[]
  canDecide: boolean
  canRatify: boolean
  workflowLevel: WorkflowLevel
  agentDecisions: AgentDecisions
  /** Why the agent can't record a decision here, when it can't. */
  note?: string
  /** One plain spoken sentence for voice clients: no ids, URLs or markdown. */
  headline: string
  /** When the subject last changed (spec or plan updatedAt), ISO. */
  updatedAt: string
  url: string
}

type Candidate = {
  subjectType: 'spec' | 'code_plan'
  subjectId: string
  productId: string
  review: ReviewListRow | null
  reason: string
  lenses: Lens[]
  staleApproval: boolean
}

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low']

/**
 * Everything on the review side of My Work, ranked: open reviews waiting on
 * the person (the same `review:<id>` items as Needs you), open reviews in
 * their architect areas (the lens panel), approvals of theirs gone stale,
 * and specs and plans under their responsibility that nobody has asked to
 * have reviewed and no approval covers. Items with an open review are keyed
 * `review:<id>`; the rest `spec:<id>` or `code_plan:<id>`.
 */
async function buildReviewQueue(userId: string, ctx: WorkContext, awaiting: ReviewListRow[], admin?: string[]): Promise<ReviewQueueRow[]> {
  const { productIds, productName, emProducts, architectOf, ownedAssetIds } = ctx
  if (!productIds.length) return []
  const today = new Date().toISOString().slice(0, 10)
  const candidates = new Map<string, Candidate>()
  const add = (c: Candidate) => { if (!candidates.has(`${c.subjectType}:${c.subjectId}`)) candidates.set(`${c.subjectType}:${c.subjectId}`, c) }

  for (const r of awaiting) {
    const me = r.participants.find((p) => p.userId === userId)!
    const reason = me.reason === 'requested' ? 'reviewer' : me.reason
    add({ subjectType: r.subjectType, subjectId: r.subjectId, productId: r.productId, review: r, reason, lenses: lensesForReviewReason(reason), staleApproval: false })
  }
  for (const r of await architectReviews(userId, architectOf)) {
    const me = r.participants.find((p) => p.userId === userId)
    // Already decided on the current content: nothing to do.
    if (me && me.decision !== 'pending' && !me.outdated) continue
    add({ subjectType: r.subjectType, subjectId: r.subjectId, productId: r.productId, review: r, reason: 'architect', lenses: ['architect'], staleApproval: false })
  }

  // Approvals I gave that the content has since outrun, with no review open on it now.
  const stale = await db.select({ r: reviews, reason: reviewParticipants.reason }).from(reviewParticipants).innerJoin(reviews, eq(reviewParticipants.reviewId, reviews.id))
    .where(and(eq(reviewParticipants.userId, userId), eq(reviewParticipants.decision, 'approved'), eq(reviews.state, 'stale'), inArray(reviews.productId, productIds)))
  const staleSubjects = new Map<string, { r: typeof reviews.$inferSelect; reason: string }>()
  for (const x of stale) staleSubjects.set(`${x.r.subjectType}:${x.r.subjectId}`, x)

  // Live specs and plans under my responsibility, for unrequested items.
  const liveSpecs = await db.select().from(specs).where(and(inArray(specs.productId, productIds), inArray(specs.status, ['draft', 'in_review', 'active'])))
  const levels = new Map<string, WorkflowLevel>()
  const levelOf = async (productId: string) => {
    if (!levels.has(productId)) levels.set(productId, (await getWorkflowLevel(productId)).level)
    return levels.get(productId)!
  }
  const livePlans = (await db.select().from(codePlans).where(and(inArray(codePlans.productId, productIds), inArray(codePlans.status, ['draft', 'active', 'completed']))))
  // A completed plan nobody reviewed is only a catch-up item where reviews are expected.
  const plans: typeof livePlans = []
  for (const p of livePlans) if (p.status !== 'completed' || (await levelOf(p.productId)) !== 'open') plans.push(p)
  const specIds = liveSpecs.map((x) => x.id)
  const planIds = plans.map((x) => x.id)
  const links = specIds.length ? await db.select().from(specLinks).where(inArray(specLinks.specId, specIds)) : []
  const targetPlanIds = [...new Set([...planIds, ...links.filter((l) => l.targetType === 'code_plan').map((l) => l.targetId)])]
  const [planTargets, itemLinks] = await Promise.all([
    targetPlanIds.length ? db.select({ planId: codePlanAssets.codePlanId, assetId: codePlanAssets.assetId }).from(codePlanAssets).where(inArray(codePlanAssets.codePlanId, targetPlanIds)) : [],
    db.select({ planId: workItemCodePlans.codePlanId, severity: workItems.severity, assetId: workItems.assetId, itemId: workItems.id })
      .from(workItemCodePlans).innerJoin(workItems, eq(workItemCodePlans.workItemId, workItems.id)).where(inArray(workItems.productId, productIds)),
  ])
  const directItems = links.filter((l) => l.targetType === 'work_item').map((l) => l.targetId)
  const itemRows = directItems.length ? await db.select({ id: workItems.id, severity: workItems.severity, assetId: workItems.assetId }).from(workItems).where(inArray(workItems.id, directItems)) : []
  const assetsOfPlan = (planId: string) => planTargets.filter((t) => t.planId === planId).map((t) => t.assetId)
  const assetsOfSpec = (specId: string) => {
    const mine = links.filter((l) => l.specId === specId)
    return [
      ...mine.filter((l) => l.targetType === 'asset').map((l) => l.targetId),
      ...mine.filter((l) => l.targetType === 'code_plan').flatMap((l) => assetsOfPlan(l.targetId)),
      ...itemRows.filter((w) => mine.some((l) => l.targetType === 'work_item' && l.targetId === w.id) && w.assetId).map((w) => w.assetId!),
    ]
  }
  // Product admins (org owners/admins, solo owners) answer for everything unreviewed in it, after any closer responsibility.
  const adminProducts = admin ?? await administeredProducts(userId, productIds)
  const responsibleFor = (productId: string, assetIds: string[], area: string | null | undefined, isSpec: boolean): { reason: string; lenses: Lens[] } | null => {
    if (assetIds.some((a) => ownedAssetIds.includes(a))) return { reason: 'code_owner', lenses: ['code_owner'] }
    if (isSpec && architectOf.some((a) => a.productId === productId && (!a.area || a.area.toLowerCase() === (area ?? '').toLowerCase()))) return { reason: 'architect', lenses: ['architect'] }
    if (emProducts.includes(productId)) return { reason: 'eng_manager', lenses: ['eng_manager'] }
    if (adminProducts.includes(productId)) return { reason: 'admin', lenses: ['eng_manager'] }
    return null
  }
  const [specInfo, planInfo] = await Promise.all([
    subjectReviewInfo('spec', liveSpecs.map((x) => ({ id: x.id, version: x.version }))),
    subjectReviewInfo('code_plan', plans.map((x) => ({ id: x.id, version: x.revision }))),
  ])
  // A draft the person's agent created isn't their own work until they create or edit it in person.
  const editedInPerson = await personallyEditedSpecs(userId, liveSpecs.filter((x) => x.createdById === userId).map((x) => x.id))
  const wroteSpec = (sp: { id: string; createdById: string | null; createdByKind: string | null }) =>
    sp.createdById === userId && (sp.createdByKind !== 'agent' || editedInPerson.has(sp.id))
  const wrotePlan = (pl: { creatorId: string; ownerId: string | null; createdByKind: string | null }) =>
    pl.ownerId === userId || (pl.creatorId === userId && pl.createdByKind !== 'agent')
  for (const sp of liveSpecs) {
    const info = specInfo.get(sp.id)!
    if (info.openReview || info.approvedNow) continue
    const staleMine = staleSubjects.get(`spec:${sp.id}`)
    if (staleMine) { add({ subjectType: 'spec', subjectId: sp.id, productId: sp.productId, review: null, reason: 'approver', lenses: lensesForReviewReason(staleMine.reason), staleApproval: true }); continue }
    // Nobody reviews their own work while someone else could.
    if (wroteSpec(sp)) continue
    const why = responsibleFor(sp.productId, assetsOfSpec(sp.id), sp.area, true)
    if (why) add({ subjectType: 'spec', subjectId: sp.id, productId: sp.productId, review: null, ...why, staleApproval: false })
  }
  for (const pl of plans) {
    const info = planInfo.get(pl.id)!
    if (info.openReview || info.approvedNow) continue
    const staleMine = staleSubjects.get(`code_plan:${pl.id}`)
    if (staleMine) { add({ subjectType: 'code_plan', subjectId: pl.id, productId: pl.productId, review: null, reason: 'approver', lenses: lensesForReviewReason(staleMine.reason), staleApproval: true }); continue }
    if (wrotePlan(pl)) continue
    const why = responsibleFor(pl.productId, assetsOfPlan(pl.id), null, false)
    if (why) add({ subjectType: 'code_plan', subjectId: pl.id, productId: pl.productId, review: null, ...why, staleApproval: false })
  }
  if (!candidates.size) return []

  // Facts for every candidate, including reviewed subjects not in the live lists above.
  const all = [...candidates.values()]
  const cSpecIds = all.filter((c) => c.subjectType === 'spec').map((c) => c.subjectId)
  const cPlanIds = all.filter((c) => c.subjectType === 'code_plan').map((c) => c.subjectId)
  const [specRows, planRows] = await Promise.all([
    cSpecIds.length ? db.select().from(specs).where(inArray(specs.id, cSpecIds)) : [],
    cPlanIds.length ? db.select().from(codePlans).where(inArray(codePlans.id, cPlanIds)) : [],
  ])
  const [sInfo, pInfo, deliveries, planSpecLinks, notStarted] = await Promise.all([
    subjectReviewInfo('spec', specRows.map((x) => ({ id: x.id, version: x.version }))),
    subjectReviewInfo('code_plan', planRows.map((x) => ({ id: x.id, version: x.revision }))),
    specDeliveries(cSpecIds),
    cPlanIds.length ? db.select().from(specLinks).where(and(eq(specLinks.targetType, 'code_plan'), inArray(specLinks.targetId, cPlanIds))) : [],
    planTaskRows(cPlanIds, ['not_started']),
  ])
  const allSpecLinks = cSpecIds.length ? await db.select().from(specLinks).where(inArray(specLinks.specId, cSpecIds)) : []
  const planSpecs = new Map<string, string[]>()
  for (const l of planSpecLinks) if (l.relationshipType === 'creates' || l.relationshipType === 'revises') planSpecs.set(l.targetId, [...(planSpecs.get(l.targetId) ?? []), l.specId])
  const settings = new Map<string, { level: WorkflowLevel; agentDecisions: AgentDecisions; canRatify: boolean; canWrite: boolean }>()
  for (const productId of new Set(all.map((c) => c.productId))) {
    const [level, agent, ratify, role] = await Promise.all([levelOf(productId), getAgentDecisions(productId), canRatify(userId, productId), getProductRole(userId, productId)])
    settings.set(productId, { level, agentDecisions: agent.value, canRatify: ratify, canWrite: role === 'editor' || role === 'admin' })
  }
  const severityOf = (specId: string | null, planIds: string[]): Severity | null => {
    const sev = [
      ...(specId ? itemRows.filter((w) => allSpecLinks.some((l) => l.specId === specId && l.targetType === 'work_item' && l.targetId === w.id)).map((w) => w.severity) : []),
      ...itemLinks.filter((w) => planIds.includes(w.planId)).map((w) => w.severity),
    ] as Severity[]
    return SEVERITIES.find((x) => sev.includes(x)) ?? null
  }

  const rows: (Omit<ReviewQueueRow, 'rank' | 'bundleId' | 'alsoInBundles'> & { score: number })[] = []
  for (const c of all) {
    const isSpec = c.subjectType === 'spec'
    const spec = isSpec ? specRows.find((x) => x.id === c.subjectId) : undefined
    const plan = !isSpec ? planRows.find((x) => x.id === c.subjectId) : undefined
    if (!spec && !plan) continue
    const info = (isSpec ? sInfo : pInfo).get(c.subjectId)!
    const version = spec?.version ?? plan!.revision
    const set = settings.get(c.productId)!
    const r = c.review
    const me = r?.participants.find((p) => p.userId === userId) ?? null
    const anyRequired = !!r?.participants.some((p) => p.required)
    const required = !!me && (me.required || !anyRequired)
    const counted = r ? (anyRequired ? r.participants.filter((p) => p.required) : r.participants) : []
    const othersWaiting = counted.filter((p) => p.userId !== userId && !(p.decision === 'approved' && !p.outdated))
    const pending = !!me && (me.decision === 'pending' || me.outdated)
    const lastDecision = required && pending && othersWaiting.length === 0
    const delivery = isSpec ? deliveries.get(c.subjectId)!.deliveryState : planDeliveryState(plan!.status)
    const pinned = isSpec ? deliveries.get(c.subjectId)!.pinnedVersion : null
    const versionsBehind = pinned !== null && pinned < version ? version - pinned : pinned !== null ? 0 : null
    const waitingTasks = notStarted.filter((t) => t.planId === c.subjectId).length
    const gatedBlocks = set.level !== 'gated' || info.approvedNow ? 0
      : isSpec ? (spec!.status === 'active' ? 0 : 1 + deliveries.get(c.subjectId)!.plans.draft + deliveries.get(c.subjectId)!.plans.active)
        : plan!.status === 'draft' ? 1 + waitingTasks : plan!.status === 'active' ? waitingTasks : 0
    const due = dueState(r?.dueAt ?? null, today)
    const staleReview = c.staleApproval ? staleSubjects.get(`${c.subjectType}:${c.subjectId}`)!.r : null
    const drift = me?.outdated && me.decidedAtVersion !== null ? version - me.decidedAtVersion
      : staleReview?.approvedVersion ? version - staleReview.approvedVersion : versionsBehind ?? 0
    const linkedPlanIds = isSpec ? allSpecLinks.filter((l) => l.specId === c.subjectId && l.targetType === 'code_plan').map((l) => l.targetId) : [c.subjectId]
    const since = r?.requestedAt ? Date.parse(r.requestedAt) : (spec?.updatedAt ?? plan!.updatedAt).getTime()
    const factors = {
      blocks: required && pending ? gatedBlocks : 0, lastDecision, due, delivery, required: !r || required, drift,
      severity: severityOf(isSpec ? c.subjectId : null, linkedPlanIds), ageDays: (Date.now() - since) / 86_400_000,
    }
    const section = sectionFor({
      participant: !!me, required, pending, outdated: !!me?.outdated, staleApproval: c.staleApproval, lastDecision,
      gatedBlocks, overdue: due === 'overdue', approvedNow: info.approvedNow, delivery, hasReview: !!r,
    })
    const authored = isSpec ? wroteSpec(spec!) : wrotePlan(plan!)
    const blocked = set.agentDecisions === 'blocked'
    const canDecide = set.canWrite && !blocked && (r ? !!me : isSpec && !authored)
    const verb = section === 'look_again' ? 'Look again'
      : section === 'catch_up' ? (canDecide && set.canRatify ? 'Ratify' : r ? 'Review' : canDecide ? 'Approve' : 'Request review')
        : section === 'unrequested' ? (canDecide ? 'Approve' : 'Request review') : 'Review'
    const key = r ? `review:${r.id}` : `${c.subjectType}:${c.subjectId}`
    const title = spec?.title ?? plan!.title
    const why = rankWhy(factors)
    rows.push({
      key, subjectType: c.subjectType, subjectId: c.subjectId, title, productId: c.productId, product: productName.get(c.productId) ?? '',
      section, verb, reason: c.reason, lenses: c.lenses, why, score: rankScore(factors),
      effort: effortOf({ bodyLength: (spec?.body ?? plan?.description ?? '').length, linkedSpecs: isSpec ? 0 : (planSpecs.get(c.subjectId) ?? []).length, versionsBehind }),
      reviewId: r?.id ?? info.reviewId, reviewState: info.reviewState, requestedVia: r?.requestedVia ?? (staleReview?.requestedByKind as 'user' | 'agent' | undefined) ?? null, agentInvolved: r?.agentInvolved ?? info.agentInvolved,
      // With no review yet, approving opens one with the person as a required reviewer.
      version, deliveryState: delivery, versionsBehind, required: factors.required, dueAt: r?.dueAt ?? null, waitingOn: othersWaiting.map((p) => p.name),
      canDecide, canRatify: set.canRatify, workflowLevel: set.level, agentDecisions: set.agentDecisions,
      ...(blocked ? { note: AGENT_DECISIONS_BLOCKED } : {}),
      headline: queueHeadline({ subjectType: c.subjectType, title, version, section, verb, why }),
      updatedAt: (spec?.updatedAt ?? plan!.updatedAt).toISOString(),
      url: `${isSpec ? '/specs' : '/plans'}/${c.subjectId}${r ? '#review' : ''}`,
    })
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return orderQueue(rows, planSpecs).map(({ score: _score, ...row }) => row)
}

export type ReviewQueueFilters = {
  productId?: string
  section?: ReviewSection
  lens?: Lens
  subjectType?: 'spec' | 'code_plan'
  limit?: number
  cursor?: string
}

const QUEUE_PAGE = 5
const QUEUE_MAX = 25
/** About one sitting's worth of reviews. */
const PASS_SIZE = 12

/**
 * The review side of My Work for an agent. With no drill-down filter it
 * returns a summary (section counts, the next few items, lenses, a suggested
 * pass), never the whole queue; with section, lens, subjectType, limit or
 * cursor it returns one page of rows in rank order.
 */
export async function getReviewQueue(userId: string, filters: ReviewQueueFilters = {}) {
  const ctx = await workContext(userId, { productId: filters.productId })
  const awaiting = ctx.productIds.length ? await listOpenReviews(userId, { productIds: ctx.productIds, awaitingUserId: userId }) : []
  const adminProducts = await administeredProducts(userId, ctx.productIds)
  const all = await buildReviewQueue(userId, ctx, awaiting, adminProducts)
  // Deferrals drop rows out of the queue and suggestedPass; the summary still
  // counts them, so a deferred blocking item isn't hidden.
  const deferredIds = await activeDeferrals(userId, all)
  const isDeferred = (r: { reviewId: string | null }) => r.reviewId !== null && deferredIds.has(r.reviewId)
  const deferredRows = all.filter(isDeferred)
  const queue = all.filter((r) => !isDeferred(r))
  const drill = filters.section || filters.lens || filters.subjectType || filters.limit || filters.cursor
  if (drill) {
    const rows = queue.filter((q) => (!filters.section || q.section === filters.section)
      && (!filters.lens || q.lenses.includes(filters.lens)) && (!filters.subjectType || q.subjectType === filters.subjectType))
    return paginate(rows, { limit: Math.min(filters.limit ?? QUEUE_PAGE, QUEUE_MAX), cursor: filters.cursor })
  }
  const sections = REVIEW_SECTIONS.map((section) => {
    const rows = queue.filter((q) => q.section === section)
    return { section, label: SECTION_LABELS[section], count: rows.length, top: rows[0]?.title ?? null }
  })
  // One sitting: the top of the ranked queue, grouped by section in the order
  // each section's best item appears.
  const suggestedPass: { section: ReviewSection; count: number }[] = []
  for (const q of queue.slice(0, PASS_SIZE)) {
    const entry = suggestedPass.find((p) => p.section === q.section)
    if (entry) entry.count++
    else suggestedPass.push({ section: q.section, count: 1 })
  }
  // The queue's lenses cover every lens its rows carry: a product admin's
  // unreviewed items surface under eng_manager even with no responsibility, and
  // a review can outlive the responsibility that put the person on it. My Work
  // keeps the responsibility-based list, since its lens panels come from those.
  const offered = new Set<Lens>([...ctx.lenses, ...queue.flatMap((q) => q.lenses), ...(adminProducts.length ? ['eng_manager' as const] : [])])
  const lenses = LENS_ORDER.filter((l) => offered.has(l))
  return {
    total: queue.length,
    totals: { spec: queue.filter((q) => q.subjectType === 'spec').length, code_plan: queue.filter((q) => q.subjectType === 'code_plan').length },
    sections, next: queue.slice(0, QUEUE_PAGE), lenses, defaultLens: defaultLensOf(lenses), suggestedPass,
    deferred: { total: deferredRows.length, blocking: deferredRows.filter((r) => r.section === 'blocking').length },
  }
}
