import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from './index'
import { planTaskRows } from './plan-tasks'
import { assetCapabilities, assetCapabilityDeliveries, codePlans, reviewParticipants, reviews, specLinks, specRevisions, specs } from './schema'
import type { ReviewState, ReviewSubjectType } from './schema.sqlite'
import type { NotificationInput } from './notifications'

/**
 * Review state that other writers must keep consistent: recomputing a
 * review's state and reacting when its subject gets a new version. Kept free
 * of imports from specs.ts / mutations.ts so both can call it without cycles.
 */

export const OPEN_STATES: ReviewState[] = ['open', 'changes_requested']

/**
 * `version` is the subject's current version. `contentSince` is the oldest
 * version whose title and body are identical to the current one, so a
 * decision made at or after it still stands. Specs only version on content
 * changes now, but older workspaces have versions created by status edits;
 * this looks past them. Plans only change revision when content changes, so
 * for them the two are equal.
 */
export type SubjectVersion = { version: number; contentSince: number }

export async function subjectVersion(subjectType: ReviewSubjectType, subjectId: string): Promise<SubjectVersion | null> {
  if (subjectType === 'code_plan') {
    const plan = await db.query.codePlans.findFirst({ where: eq(codePlans.id, subjectId) })
    return plan ? { version: plan.revision, contentSince: plan.revision } : null
  }
  const spec = await db.query.specs.findFirst({ where: eq(specs.id, subjectId) })
  if (!spec) return null
  const revisions = await db.select().from(specRevisions).where(eq(specRevisions.specId, subjectId)).orderBy(desc(specRevisions.version))
  // Only the text a reviewer reads counts. Older data has versions created by
  // status or metadata edits; this looks past them to the last real change.
  const same = (r: typeof revisions[number]) => r.body === spec.body && r.title === spec.title
  let contentSince = spec.version
  for (const r of revisions) {
    if (r.version > spec.version) continue
    if (!same(r)) break
    contentSince = r.version
  }
  return { version: spec.version, contentSince }
}

/** A decision made at `decidedAt` still covers the subject as it reads now. */
export function decisionIsCurrent(decidedAt: number | null, v: SubjectVersion | null) {
  return v !== null && decidedAt !== null && decidedAt >= v.contentSince
}

export async function currentSubjectVersion(subjectType: ReviewSubjectType, subjectId: string): Promise<number | null> {
  return (await subjectVersion(subjectType, subjectId))?.version ?? null
}

/**
 * While a review is open, only decisions that cover the current content count.
 * Any required participant requesting changes blocks it; every required
 * participant approving closes it as approved. With no required participants,
 * everyone on the review counts as required.
 */
export async function recomputeReview(reviewId: string): Promise<ReviewState | null> {
  const review = await db.query.reviews.findFirst({ where: eq(reviews.id, reviewId) })
  if (!review || !OPEN_STATES.includes(review.state as ReviewState)) return (review?.state as ReviewState) ?? null
  const v = await subjectVersion(review.subjectType as ReviewSubjectType, review.subjectId)
  if (!v) return review.state as ReviewState
  const participants = await db.select().from(reviewParticipants).where(eq(reviewParticipants.reviewId, reviewId))
  const required = participants.some((p) => p.required) ? participants.filter((p) => p.required) : participants
  const current = (p: typeof participants[number]) => decisionIsCurrent(p.decidedAtVersion, v)
  let state: ReviewState = 'open'
  if (required.some((p) => current(p) && p.decision === 'changes_requested')) state = 'changes_requested'
  else if (required.length > 0 && required.every((p) => current(p) && p.decision === 'approved')) state = 'approved'
  await db.update(reviews).set(state === 'approved'
    ? { state, approvedVersion: v.version, closedAt: new Date() }
    : { state }).where(eq(reviews.id, reviewId))
  return state
}

/**
 * A subject got a new version. Open reviews re-evaluate (decisions on older
 * content stop counting); approved reviews become stale when the content they
 * approved has changed — an approval of v3 says nothing about v4, and nothing
 * silently carries it forward.
 */
export async function onSubjectRevised(subjectType: ReviewSubjectType, subjectId: string, actorId?: string) {
  const rows = await db.select().from(reviews).where(and(eq(reviews.subjectType, subjectType), eq(reviews.subjectId, subjectId), inArray(reviews.state, [...OPEN_STATES, 'approved'])))
  if (!rows.length) return
  const v = await subjectVersion(subjectType, subjectId)
  const notices: NotificationInput[] = []
  const title = subjectType === 'spec'
    ? (await db.query.specs.findFirst({ where: eq(specs.id, subjectId) }))?.title ?? ''
    : (await db.query.codePlans.findFirst({ where: eq(codePlans.id, subjectId) }))?.title ?? ''
  const url = subjectType === 'spec' ? `/specs/${subjectId}` : `/plans/${subjectId}`
  const base = { productId: rows[0].productId, subjectType, subjectId, url, actorId: actorId ?? null }
  for (const r of rows) {
    const participants = await db.select().from(reviewParticipants).where(eq(reviewParticipants.reviewId, r.id))
    if (r.state === 'approved') {
      if (decisionIsCurrent(r.approvedVersion, v)) continue
      await db.update(reviews).set({ state: 'stale' }).where(eq(reviews.id, r.id))
      // The people who approved, and whoever asked, should know the approval no longer covers the text.
      for (const p of participants.filter((p) => p.decision === 'approved')) {
        notices.push({ ...base, userId: p.userId, eventType: 'review.stale', reason: 'approver', title: `${title} changed after you approved v${r.approvedVersion}` })
      }
      if (r.requestedById) notices.push({ ...base, userId: r.requestedById, eventType: 'review.stale', reason: 'requester', title: `${title} changed since its v${r.approvedVersion} approval` })
    } else {
      await recomputeReview(r.id)
      // Reviewers whose decision no longer covers the content need to look again.
      for (const p of participants.filter((p) => p.decision !== 'pending' && !decisionIsCurrent(p.decidedAtVersion, v))) {
        notices.push({ ...base, userId: p.userId, eventType: 'review.updated', reason: 'reviewer', title: `${title} was revised to v${v?.version} — your review needs another look` })
      }
    }
  }
  if (notices.length) {
    const { publish } = await import('./notification-delivery')
    await publish(notices, { productId: rows[0].productId })
  }
}

/** The most recent version an approval covered, even if the subject has moved on since. */
export async function lastApprovedVersion(subjectType: ReviewSubjectType, subjectId: string): Promise<number | null> {
  const [row] = await db.select({ v: reviews.approvedVersion }).from(reviews)
    .where(and(eq(reviews.subjectType, subjectType), eq(reviews.subjectId, subjectId), isNotNull(reviews.approvedVersion), inArray(reviews.state, ['approved', 'stale'])))
    .orderBy(desc(reviews.approvedVersion)).limit(1)
  return row?.v ?? null
}

export type ApprovalProvenance = {
  reviewId: string
  /** At least one approval it rests on was recorded through an agent. */
  agentRecorded: boolean
  /** At least one approval it rests on ratifies an approval given outside CodePlans. */
  ratified: boolean
  retroactive: boolean
  approvals: { userId: string; decidedVia: 'user' | 'agent'; keyName: string | null; ratified: boolean; ratificationNote: string | null; decidedAt: Date | null }[]
}

/**
 * How the approval that covers the subject's current content was recorded,
 * or null when none covers it. Chips, the activation warning and the review
 * gate hook read this so agent-recorded and ratified approvals never pass
 * as plain clicks.
 */
export async function approvalProvenance(subjectType: ReviewSubjectType, subjectId: string): Promise<ApprovalProvenance | null> {
  const [review] = await db.select().from(reviews)
    .where(and(eq(reviews.subjectType, subjectType), eq(reviews.subjectId, subjectId), isNotNull(reviews.approvedVersion), inArray(reviews.state, ['approved', 'stale'])))
    .orderBy(desc(reviews.approvedVersion), desc(reviews.closedAt)).limit(1)
  if (!review || !decisionIsCurrent(review.approvedVersion, await subjectVersion(subjectType, subjectId))) return null
  const approvals = (await db.select().from(reviewParticipants).where(and(eq(reviewParticipants.reviewId, review.id), eq(reviewParticipants.decision, 'approved'))))
    .map((p) => ({ userId: p.userId, decidedVia: (p.decidedVia ?? 'user') as 'user' | 'agent', keyName: p.decidedViaKeyName, ratified: p.ratified, ratificationNote: p.ratificationNote, decidedAt: p.decidedAt }))
  return {
    reviewId: review.id, retroactive: review.retroactive, approvals,
    agentRecorded: approvals.some((a) => a.decidedVia === 'agent'), ratified: approvals.some((a) => a.ratified),
  }
}

/** True when an approval still covers the subject's current content. */
export async function isApprovedNow(subjectType: ReviewSubjectType, subjectId: string): Promise<boolean> {
  const [approved, v] = await Promise.all([lastApprovedVersion(subjectType, subjectId), subjectVersion(subjectType, subjectId)])
  return decisionIsCurrent(approved, v)
}

/**
 * Plans have no content snapshots; their revision number moves when what the
 * plan commits to changes — scope (targets, addressed work items), linked
 * specs or the description — so plan reviews can pin to it.
 */
export async function bumpPlanRevision(planId: string, actorId?: string) {
  const [plan] = await db.update(codePlans).set({ revision: sql`${codePlans.revision} + 1` }).where(eq(codePlans.id, planId)).returning({ id: codePlans.id })
  if (plan) await onSubjectRevised('code_plan', planId, actorId)
}

/**
 * Where the work a spec describes stands, from plans linked to it with a
 * creates or revises relationship (references don't count; cancelled plans
 * are ignored):
 *  - delivered: a plan completed and none is still draft or active;
 *  - in_flight: a plan is active or has started work;
 *  - not_started: otherwise, including specs with no such plans.
 * `pinnedVersion` is the newest spec version a delivery in an asset's record
 * names, whichever plan made it; null when none does, even if the work is
 * delivered. Removed capabilities count: the version was still delivered.
 * With `assetId`, only that asset's deliveries set it; the state never changes.
 *
 * This is the only definition of "delivered" for a spec. Don't derive it
 * from capabilities or plans elsewhere.
 */
export type DeliveryState = 'not_started' | 'in_flight' | 'delivered'
export type SpecDelivery = { deliveryState: DeliveryState; plans: { draft: number; active: number; completed: number }; pinnedVersion: number | null }

export async function specDeliveries(specIds: string[], assetId?: string): Promise<Map<string, SpecDelivery>> {
  const out = new Map<string, SpecDelivery>()
  for (const id of specIds) out.set(id, { deliveryState: 'not_started', plans: { draft: 0, active: 0, completed: 0 }, pinnedVersion: null })
  if (!specIds.length) return out
  const links = (await db.select().from(specLinks).where(and(inArray(specLinks.specId, specIds), eq(specLinks.targetType, 'code_plan'))))
    .filter((l) => l.relationshipType === 'creates' || l.relationshipType === 'revises')
  const planIds = [...new Set(links.map((l) => l.targetId))]
  const [plans, started, pins] = await Promise.all([
    planIds.length ? db.select({ id: codePlans.id, status: codePlans.status }).from(codePlans).where(inArray(codePlans.id, planIds)) : [],
    planTaskRows(planIds, ['in_progress', 'done']),
    db.select({ specId: assetCapabilityDeliveries.specId, version: assetCapabilityDeliveries.specVersion, assetId: assetCapabilities.assetId }).from(assetCapabilityDeliveries)
      .innerJoin(assetCapabilities, eq(assetCapabilityDeliveries.capabilityId, assetCapabilities.id))
      .where(inArray(assetCapabilityDeliveries.specId, specIds)),
  ])
  const status = new Map(plans.map((p) => [p.id, p.status as string]))
  const hasStarted = new Set(started.map((t) => t.planId))
  for (const id of specIds) {
    const mine = links.filter((l) => l.specId === id).map((l) => l.targetId).filter((pid) => status.has(pid) && status.get(pid) !== 'cancelled')
    const count = (s: string) => mine.filter((pid) => status.get(pid) === s).length
    const counts = { draft: count('draft'), active: count('active'), completed: count('completed') }
    // A recorded delivery is delivered work too, even when no plan says it creates or revises the spec.
    const delivered = counts.completed > 0 || pins.some((p) => p.specId === id)
    const deliveryState: DeliveryState = delivered && counts.draft === 0 && counts.active === 0 ? 'delivered'
      : counts.active > 0 || delivered || mine.some((pid) => hasStarted.has(pid)) ? 'in_flight' : 'not_started'
    const pinned = pins.filter((p) => p.specId === id && p.version !== null && (!assetId || p.assetId === assetId)).map((p) => p.version!)
    out.set(id, { deliveryState, plans: counts, pinnedVersion: pinned.length ? Math.max(...pinned) : null })
  }
  return out
}

/** A plan's delivery is its own status (cancelled plans aren't reviewable). */
export function planDeliveryState(status: string): DeliveryState {
  return status === 'completed' ? 'delivered' : status === 'active' ? 'in_flight' : 'not_started'
}

export type SubjectReviewState = 'none' | 'open' | 'changes_requested' | 'approved' | 'stale'
export type SubjectReviewInfo = {
  reviewState: SubjectReviewState
  /** The open review, else the most recent one. */
  reviewId: string | null
  openReview: typeof reviews.$inferSelect | null
  agentInvolved: boolean
  approvedNow: boolean
  lastApprovedVersion: number | null
}

/**
 * Review standing for many subjects at once (list rows and the review
 * queue). Content history is only read for subjects whose last approval is
 * older than their version, where status-only versions might still be covered.
 */
export async function subjectReviewInfo(subjectType: ReviewSubjectType, subjects: { id: string; version: number }[]): Promise<Map<string, SubjectReviewInfo>> {
  const out = new Map<string, SubjectReviewInfo>()
  if (!subjects.length) return out
  const rows = await db.select().from(reviews)
    .where(and(eq(reviews.subjectType, subjectType), inArray(reviews.subjectId, subjects.map((s) => s.id)))).orderBy(desc(reviews.requestedAt))
  const parts = rows.length ? await db.select({ reviewId: reviewParticipants.reviewId, decision: reviewParticipants.decision, decidedVia: reviewParticipants.decidedVia })
    .from(reviewParticipants).where(inArray(reviewParticipants.reviewId, rows.map((r) => r.id))) : []
  for (const s of subjects) {
    const mine = rows.filter((r) => r.subjectId === s.id)
    const open = mine.find((r) => OPEN_STATES.includes(r.state as ReviewState)) ?? null
    const approvedVersions = mine.filter((r) => (r.state === 'approved' || r.state === 'stale') && r.approvedVersion !== null).map((r) => r.approvedVersion!)
    const lastApproved = approvedVersions.length ? Math.max(...approvedVersions) : null
    const approvedNow = lastApproved !== null && (lastApproved >= s.version || decisionIsCurrent(lastApproved, await subjectVersion(subjectType, s.id)))
    const shown = open ?? mine[0] ?? null
    const agentInvolved = !!shown && (shown.requestedByKind === 'agent' || shown.closedVia === 'agent'
      || parts.some((p) => p.reviewId === shown.id && p.decision !== 'pending' && p.decidedVia === 'agent'))
    out.set(s.id, {
      reviewState: open ? open.state as SubjectReviewState : approvedNow ? 'approved' : lastApproved !== null ? 'stale' : 'none',
      reviewId: shown?.id ?? null, openReview: open, agentInvolved, approvedNow, lastApprovedVersion: lastApproved,
    })
  }
  return out
}
