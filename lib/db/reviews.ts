import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './index'
import { assetOwners, assets, codePlanAssets, codePlans, comments, productMembers, reviewDecisions, reviewParticipants, reviews, specLinks, specRevisions, specs, tasks, users } from './schema'
import { ForbiddenError, NOT_ACCESSIBLE_MESSAGE, assertCanWrite, getProductRole } from './authz'
import { logAudit } from './audit'
import { specAssetAnchors } from './specs'
import { getProductAudience } from './comments'
import { AGENT_DECISIONS_BLOCKED, getAgentDecisions, getWorkflowLevel } from './workflow'
import { completeForSubject } from './notifications'
import { OPEN_STATES, approvalProvenance, decisionIsCurrent, isApprovedNow, lastApprovedVersion, recomputeReview, specDeliveries, subjectReviewInfo, subjectVersion, type SubjectVersion } from './review-state'
import { viaPayload, type ArtifactActor } from './attribution'
import type { AgentDecisions, ReviewDecision, ReviewReason, ReviewState, ReviewSubjectType, ReviewVia, WorkflowLevel } from './schema.sqlite'
import { lensInput, type ReviewLens } from '@/lib/review-metadata'

export const reviewSubjectType = z.enum(['spec', 'code_plan'])
export const reviewDecisionInput = z.enum(['approved', 'changes_requested', 'commented'])
export const reviewRequestInput = z.object({
  subjectType: reviewSubjectType,
  subjectId: z.string().min(1),
  reviewers: z.array(z.object({ userId: z.string(), required: z.boolean().optional() })).max(30).optional(),
  note: z.string().trim().max(2000).optional(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
  /** Review work that already shipped: a completed plan, by someone who may ratify. */
  retroactive: z.boolean().optional(),
})

type Subject = { productId: string; version: number; title: string; status: string; area: string | null }

async function resolveSubject(subjectType: ReviewSubjectType, subjectId: string): Promise<Subject | null> {
  if (subjectType === 'spec') {
    const s = await db.query.specs.findFirst({ where: eq(specs.id, subjectId) })
    return s ? { productId: s.productId, version: s.version, title: s.title, status: s.status, area: s.area } : null
  }
  const p = await db.query.codePlans.findFirst({ where: eq(codePlans.id, subjectId) })
  return p ? { productId: p.productId, version: p.revision, title: p.title, status: p.status, area: null } : null
}

async function requireVisible(userId: string, subjectType: ReviewSubjectType, subjectId: string) {
  const subject = await resolveSubject(subjectType, subjectId)
  if (!subject || (await getProductRole(userId, subject.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  return subject
}

/**
 * People who can review: members of the product's audience with edit access.
 * Viewers can comment, but an approval is an attestation that needs standing.
 */
export async function getReviewerPool(productId: string): Promise<{ id: string; name: string }[]> {
  const audience = await getProductAudience(productId)
  const roles = await Promise.all(audience.map((u) => getProductRole(u.id, productId)))
  return audience.filter((_, i) => roles[i] === 'editor' || roles[i] === 'admin').map((u) => ({ id: u.id, name: u.name }))
}

async function subjectAuthorIds(subjectType: ReviewSubjectType, subjectId: string): Promise<string[]> {
  if (subjectType === 'spec') {
    const s = await db.query.specs.findFirst({ where: eq(specs.id, subjectId) })
    return s?.createdById ? [s.createdById] : []
  }
  const p = await db.query.codePlans.findFirst({ where: eq(codePlans.id, subjectId) })
  return p ? [p.creatorId, ...(p.ownerId ? [p.ownerId] : [])] : []
}

/**
 * Whether this person wrote the subject themselves. A draft their agent
 * created with their key is attributed to them but they haven't read it yet,
 * so reviewing it is a real review: it only counts as theirs once they
 * created or edited it in person. Owning a plan always counts.
 */
export async function personallyAuthored(subjectType: ReviewSubjectType, subjectId: string, userId: string): Promise<boolean> {
  if (subjectType === 'code_plan') {
    const p = await db.query.codePlans.findFirst({ where: eq(codePlans.id, subjectId) })
    return !!p && (p.ownerId === userId || (p.creatorId === userId && p.createdByKind !== 'agent'))
  }
  const s = await db.query.specs.findFirst({ where: eq(specs.id, subjectId) })
  if (!s) return false
  if (s.createdById === userId && s.createdByKind !== 'agent') return true
  return (await personallyEditedSpecs(userId, [subjectId])).has(subjectId)
}

/** Specs with a version this person wrote in person (not through an agent). */
export async function personallyEditedSpecs(userId: string, specIds: string[]): Promise<Set<string>> {
  if (!specIds.length) return new Set()
  const rows = await db.select({ id: specRevisions.specId, kind: specRevisions.createdByKind }).from(specRevisions)
    .where(and(inArray(specRevisions.specId, specIds), eq(specRevisions.createdById, userId)))
  return new Set(rows.filter((r) => r.kind !== 'agent').map((r) => r.id))
}

export const REVIEW_MANAGE_FORBIDDEN = "Only the person who requested this review, the author, the product's engineering managers or an org admin can change it."

/**
 * Who may add or remove reviewers and withdraw a review: the requester, the
 * subject's author, the product's engineering managers and org owners/admins.
 * A reviewer can't reshape the review they're judging.
 */
export async function canManageReview(review: { productId: string; subjectType: string; subjectId: string; requestedById: string | null }, userId: string): Promise<boolean> {
  const role = await getProductRole(userId, review.productId)
  if (role === 'admin') return true
  if (role !== 'editor') return false
  if (review.requestedById === userId) return true
  if ((await subjectAuthorIds(review.subjectType as ReviewSubjectType, review.subjectId)).includes(userId)) return true
  const { canManageResponsibilities } = await import('./responsibilities')
  return canManageResponsibilities(userId, review.productId)
}

export const RATIFY_FORBIDDEN = "Only org owners and admins, and this product's architects and engineering managers, can ratify an approval given outside CodePlans."

/**
 * Who may vouch for an approval given outside CodePlans (ratify it): org
 * owners/admins and the product's architects and engineering managers who
 * can still write. Other reviewers approve normally.
 */
export async function canRatify(userId: string, productId: string): Promise<boolean> {
  const role = await getProductRole(userId, productId)
  if (role === 'admin') return true
  if (role !== 'editor') return false
  const rows = await db.select({ r: productMembers.responsibility }).from(productMembers)
    .where(and(eq(productMembers.productId, productId), eq(productMembers.userId, userId)))
  return rows.some((m) => m.r === 'architect' || m.r === 'eng_manager')
}

/** Decisions through an agent need the product (or its org) to allow them. */
async function assertAgentDecisionsAllowed(productId: string, actor: ArtifactActor) {
  if (actor.kind !== 'agent') return
  if ((await getAgentDecisions(productId)).value === 'blocked') throw new ForbiddenError(AGENT_DECISIONS_BLOCKED)
}

/**
 * The version a person reviewed must still be the current content: a
 * decision on text that has since changed would attest to something they
 * never read. Status-only versions from older data still count as current.
 */
function assertExpectedVersion(expected: number | undefined, v: SubjectVersion | null) {
  if (expected === undefined || !v) return
  if (expected < v.contentSince || expected > v.version) {
    throw new Error(`v${expected} is not the current content (now v${v.version}). Read the current version before deciding.`)
  }
}

const viaKeyColumns = (actor: ArtifactActor) => actor.kind === 'agent'
  ? { id: actor.key?.id ?? null, name: actor.key?.name ?? null, prefix: actor.key?.prefix ?? null }
  : { id: null, name: null, prefix: null }

/** Review work that had already started or finished when the review opened. */
async function isRetroactive(subjectType: ReviewSubjectType, subjectId: string, status: string) {
  if (subjectType === 'spec') return (await specDeliveries([subjectId])).get(subjectId)?.deliveryState !== 'not_started'
  if (status === 'completed') return true
  if (status !== 'active') return false
  return (await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.codePlanId, subjectId), inArray(tasks.status, ['in_progress', 'done']))).limit(1)).length > 0
}

export type SuggestedReviewer = { userId: string; name: string; reason: ReviewReason; required: boolean; detail: string }

/**
 * Who should review, from responsibilities:
 *  - specs: architects whose area matches the spec's (or who cover the whole
 *    product), and code owners of every asset the spec is linked to, directly
 *    or through its plans and work items. Both are required by default.
 *  - plans: code owners of each target asset (required) and the product's
 *    engineering managers (optional).
 * The requester is never suggested: nobody approves their own change, unless
 * nobody else can see the product (see requestReview).
 */
export async function suggestReviewers(subjectType: ReviewSubjectType, subjectId: string, requesterId?: string): Promise<SuggestedReviewer[]> {
  const subject = await resolveSubject(subjectType, subjectId)
  if (!subject) return []
  const out = new Map<string, Omit<SuggestedReviewer, 'name'>>()
  const add = (userId: string, reason: ReviewReason, required: boolean, detail: string) => {
    if (userId === requesterId || out.has(userId)) return
    out.set(userId, { userId, reason, required, detail })
  }
  const members = await db.select().from(productMembers).where(eq(productMembers.productId, subject.productId))
  let assetIds: string[] = []
  if (subjectType === 'spec') {
    const spec = (await db.query.specs.findFirst({ where: eq(specs.id, subjectId) }))!
    for (const m of members.filter((m) => m.responsibility === 'architect')) {
      const covers = !m.area || (!!subject.area && m.area.toLowerCase() === subject.area.toLowerCase())
      if (covers) add(m.userId, 'architect', true, m.area ? `Architect · ${m.area}` : 'Architect · whole product')
    }
    const links = await db.select().from(specLinks).where(eq(specLinks.specId, subjectId))
    assetIds = (await specAssetAnchors(spec, links)).map((a) => a.assetId)
  } else {
    assetIds = (await db.select({ id: codePlanAssets.assetId }).from(codePlanAssets).where(eq(codePlanAssets.codePlanId, subjectId))).map((r) => r.id)
  }
  if (assetIds.length) {
    const owners = await db.select({ userId: assetOwners.userId, assetId: assetOwners.assetId, assetName: assets.name })
      .from(assetOwners).innerJoin(assets, eq(assetOwners.assetId, assets.id))
      .where(inArray(assetOwners.assetId, assetIds))
    const byUser = new Map<string, string[]>()
    for (const o of owners) byUser.set(o.userId, [...(byUser.get(o.userId) ?? []), o.assetName])
    for (const [userId, names] of byUser) add(userId, 'code_owner', true, `Code owner · ${names.join(', ')}`)
  }
  if (subjectType === 'code_plan') {
    for (const m of members.filter((m) => m.responsibility === 'eng_manager')) add(m.userId, 'eng_manager', false, 'Engineering manager')
  }
  // Only people who can still review the product (edit access) are suggested.
  const pool = new Map((await getReviewerPool(subject.productId)).map((u) => [u.id, u.name]))
  return [...out.values()].filter((s) => pool.has(s.userId)).map((s) => ({ ...s, name: pool.get(s.userId)! }))
}

export async function getOpenReview(subjectType: ReviewSubjectType, subjectId: string) {
  return db.query.reviews.findFirst({
    where: and(eq(reviews.subjectType, subjectType), eq(reviews.subjectId, subjectId), inArray(reviews.state, OPEN_STATES)),
  })
}

/**
 * Open a review on the subject's current version. In an open workflow the
 * requester picks reviewers (suggestions when none are given); in a guided or
 * gated one the suggested reviewers are always added with their default
 * required flags, and the requester may add more. When nobody else can see
 * the product, the requester reviews it themselves, so a team of one can
 * still get work through a gated workflow.
 *
 * `asReviewer` (approve_spec) puts the requester on the review as a required
 * reviewer: they open it to record their own approval. Suggested reviewers
 * still join in guided and gated workflows, so that approval alone doesn't
 * bypass anyone else the workflow requires, and nobody approves their own
 * work alone while someone else could.
 */
export async function requestReview(input: z.input<typeof reviewRequestInput>, actor: ArtifactActor, opts: { asReviewer?: boolean } = {}) {
  const data = reviewRequestInput.parse(input)
  const subject = await resolveSubject(data.subjectType, data.subjectId)
  if (!subject) throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  await assertCanWrite(actor.id, { productId: subject.productId })
  const noun = data.subjectType === 'spec' ? 'spec' : 'plan'
  if (subject.status === 'completed') {
    // Delivered work can still get its review on record, after the fact, by someone who may vouch for it.
    if (!data.retroactive) throw new Error(`A completed ${noun} can only be reviewed retroactively: pass retroactive: true`)
    if (!(await canRatify(actor.id, subject.productId))) throw new ForbiddenError(RATIFY_FORBIDDEN)
  } else if (subject.status === 'superseded' || subject.status === 'archived' || subject.status === 'cancelled') {
    throw new Error(`A ${subject.status} ${noun} can't be reviewed`)
  }
  if (await getOpenReview(data.subjectType, data.subjectId)) throw new Error('This already has an open review — add reviewers to it instead')

  const { level } = await getWorkflowLevel(subject.productId)
  const suggestions = await suggestReviewers(data.subjectType, data.subjectId, actor.id)
  const audience = new Set((await getReviewerPool(subject.productId)).map((u) => u.id))
  const chosen = new Map<string, { reason: ReviewReason; required: boolean }>()
  if (level !== 'open' || (!data.reviewers && !opts.asReviewer)) for (const s of suggestions) chosen.set(s.userId, { reason: s.reason, required: s.required })
  for (const r of data.reviewers ?? []) {
    if (r.userId === actor.id || !audience.has(r.userId)) continue
    const suggested = suggestions.find((s) => s.userId === r.userId)
    const existing = chosen.get(r.userId)
    // Guided keeps suggested reviewers required; the requester can only add, not waive.
    const required = level !== 'open' && existing ? existing.required || !!r.required : r.required ?? suggested?.required ?? false
    chosen.set(r.userId, { reason: suggested?.reason ?? existing?.reason ?? 'requested', required })
  }
  const alone = audience.has(actor.id) && audience.size === 1
  if (opts.asReviewer) {
    if (!audience.has(actor.id)) throw new ForbiddenError('Recording a review decision needs edit access to this product.')
    if (chosen.size === 0 && !alone && await personallyAuthored(data.subjectType, data.subjectId, actor.id)) {
      throw new ForbiddenError(`You wrote this ${noun}, so someone else needs to approve it. Request a review from them instead.`)
    }
    const own = (await suggestReviewers(data.subjectType, data.subjectId)).find((s) => s.userId === actor.id)
    chosen.set(actor.id, { reason: alone ? 'self' : own?.reason ?? 'requested', required: true })
  } else if (chosen.size === 0) {
    // Nobody else could review it: the requester (if they could) reviews their own work.
    if (alone) chosen.set(actor.id, { reason: 'self', required: true })
    else throw new Error('Choose at least one reviewer other than yourself')
  }

  const via = actor.kind ?? 'user'
  const key = viaKeyColumns(actor)
  const retroactive = !!data.retroactive || await isRetroactive(data.subjectType, data.subjectId, subject.status)
  const review = await db.transaction(async (tx) => {
    const [row] = await tx.insert(reviews).values({
      productId: subject.productId, subjectType: data.subjectType, subjectId: data.subjectId, subjectVersion: subject.version,
      requestedById: actor.id, requestedByKind: via, requestedViaKeyId: key.id, requestedViaKeyName: key.name, requestedViaKeyPrefix: key.prefix,
      note: data.note || null, dueAt: data.dueAt ?? null, retroactive,
    }).returning()
    await tx.insert(reviewParticipants).values([...chosen].map(([userId, p]) => ({ reviewId: row.id, userId, reason: p.reason, required: p.required, addedVia: via })))
    // Workflow state, not content: moving a draft spec into review does not create a version.
    if (data.subjectType === 'spec' && subject.status === 'draft') {
      await tx.update(specs).set({ status: 'in_review' }).where(eq(specs.id, data.subjectId))
    }
    return row
  })
  await logAudit({ entityType: data.subjectType, entityId: data.subjectId, event: 'review_requested', actor, productId: subject.productId,
    payload: { title: subject.title, reviewId: review.id, version: subject.version, reviewers: [...chosen.keys()], retroactive, ...viaPayload(actor) } })
  return review
}

export type DecideOptions = {
  /** The version the person reviewed. Required through an agent; refused once the content has moved on. */
  expectedVersion?: number
  /** The approval was given outside CodePlans; this records it after the fact. */
  ratified?: boolean
  /** Who approved, when, and through what channel. Required with `ratified`. */
  ratificationNote?: string
  /** How the decision was given: free text, documented values voice, chat, cli, ide. */
  channel?: string
  /** The review lens that produced the decision, when one did. Metadata only. */
  lens?: ReviewLens
}

/**
 * Record a reviewer's decision at the subject's current version. The
 * decision is always the actor's own: through an agent it is attributed to
 * the API key's owner, needs the same participation and role as in the app,
 * must name the version they reviewed, and is stored as agent-recorded.
 * Agents never decide on their own judgement; the tools only carry a
 * person's stated decision.
 */
export async function decideReview(reviewId: string, decision: z.input<typeof reviewDecisionInput>, note: string | undefined, actor: ArtifactActor, opts: DecideOptions = {}) {
  const choice = reviewDecisionInput.parse(decision)
  const review = await db.query.reviews.findFirst({ where: eq(reviews.id, reviewId) })
  if (!review || (await getProductRole(actor.id, review.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  const via = actor.kind ?? 'user'
  if (via === 'agent') {
    await assertAgentDecisionsAllowed(review.productId, actor)
    if (opts.expectedVersion === undefined) throw new Error('Pass expectedVersion: the version the person reviewed.')
  }
  if (!OPEN_STATES.includes(review.state as ReviewState)) throw new Error('This review is closed')
  const participant = await db.query.reviewParticipants.findFirst({ where: and(eq(reviewParticipants.reviewId, reviewId), eq(reviewParticipants.userId, actor.id)) })
  if (!participant) throw new ForbiddenError('Only reviewers on this review can record a decision.')
  const role = await getProductRole(actor.id, review.productId)
  if (role !== 'editor' && role !== 'admin') throw new ForbiddenError('Recording a review decision needs edit access to this product.')
  if (choice === 'changes_requested' && !note?.trim()) throw new Error('Say what needs to change')
  const ratificationNote = opts.ratificationNote?.trim() || null
  if (opts.ratified) {
    if (choice !== 'approved') throw new Error('Only an approval can be ratified')
    if (!ratificationNote) throw new Error('Ratifying needs a note: who approved, when, and through what channel')
    if (!(await canRatify(actor.id, review.productId))) throw new ForbiddenError(RATIFY_FORBIDDEN)
  }
  const v = await subjectVersion(review.subjectType as ReviewSubjectType, review.subjectId)
  assertExpectedVersion(opts.expectedVersion, v)
  const version = v?.version ?? null
  const key = viaKeyColumns(actor)
  const channel = opts.channel?.trim().slice(0, 40) || null
  const lens = opts.lens ? lensInput.parse(opts.lens) : null
  const ratified = !!opts.ratified
  const decidedAt = new Date()
  await db.transaction(async (tx) => {
    await tx.update(reviewParticipants).set({
      decision: choice, decidedAt, decidedAtVersion: version,
      decidedVia: via, decidedViaKeyId: key.id, decidedViaKeyName: key.name, decidedViaKeyPrefix: key.prefix, decidedViaChannel: channel, decidedViaLens: lens, ratified, ratificationNote,
    }).where(eq(reviewParticipants.id, participant.id))
    // History keeps every decision as it arrived; the participant row only holds the latest.
    await tx.insert(reviewDecisions).values({
      reviewId, participantId: participant.id, userId: actor.id, decision: choice, note: note?.trim() || null, version,
      via, viaKeyId: key.id, viaKeyName: key.name, viaKeyPrefix: key.prefix, viaChannel: channel, viaLens: lens, ratified, ratificationNote, createdAt: decidedAt,
    })
  })
  if (note?.trim()) {
    await db.insert(comments).values({
      productId: review.productId, subjectType: review.subjectType, subjectId: review.subjectId, subjectVersion: version,
      reviewId, body: note.trim(), kind: 'comment', authorId: actor.id, authorType: via, channel, lens,
    })
  }
  const state = await recomputeReview(reviewId)
  // Deciding answers the request: it leaves the reviewer's inbox.
  await completeForSubject(actor.id, review.subjectType, review.subjectId, ['review.requested', 'review.updated'])
  const subject = await resolveSubject(review.subjectType as ReviewSubjectType, review.subjectId)
  await logAudit({ entityType: review.subjectType as ReviewSubjectType, entityId: review.subjectId,
    event: choice === 'approved' ? 'review_approved' : choice === 'changes_requested' ? 'review_changes_requested' : 'review_commented',
    actor, productId: review.productId,
    payload: { title: subject?.title, reviewId, version, state, decision: choice, ...viaPayload(actor), ...(ratified ? { ratified, ratificationNote } : {}) } })
  return { state, version, approvedNow: await isApprovedNow(review.subjectType as ReviewSubjectType, review.subjectId) }
}

export const approveItemInput = z.object({
  specId: z.string().min(1),
  expectedVersion: z.number().int().positive(),
  note: z.string().trim().max(2000).optional(),
  ratified: z.boolean().optional(),
  ratificationNote: z.string().trim().max(2000).optional(),
})

export type ApproveResult = {
  specId: string
  approved: boolean
  /** An approval by this person already covered this version; nothing new was recorded. */
  alreadyApproved: boolean
  activated: boolean
  status: string | null
  reviewId: string | null
  reviewState: ReviewState | null
  retroactive: boolean
  /** Other required reviewers whose approval the review still needs. */
  stillWaitingOn: { userId: string; name: string }[]
  error: string | null
}

/**
 * Approve one spec as the actor, opening a review with them on it when none
 * is open, and optionally activate it once the review is approved. Safe to
 * repeat: an approval already covering this version isn't recorded again.
 * Activation goes through the normal activation check, so a gated product
 * still waits on every required reviewer.
 */
export async function approveSpec(input: z.input<typeof approveItemInput>, actor: ArtifactActor, opts: { activate?: boolean; channel?: string } = {}): Promise<ApproveResult> {
  const out: ApproveResult = { specId: input.specId, approved: false, alreadyApproved: false, activated: false, status: null, reviewId: null, reviewState: null, retroactive: false, stillWaitingOn: [], error: null }
  try {
    const item = approveItemInput.parse(input)
    const spec = await db.query.specs.findFirst({ where: eq(specs.id, item.specId) })
    if (!spec || (await getProductRole(actor.id, spec.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
    await assertCanWrite(actor.id, { productId: spec.productId })
    await assertAgentDecisionsAllowed(spec.productId, actor)
    if (spec.status === 'superseded' || spec.status === 'archived') throw new Error(`A ${spec.status} spec can't be approved`)
    const v = await subjectVersion('spec', spec.id)
    // Checked before anything is written, so a stale call doesn't even open a review.
    assertExpectedVersion(item.expectedVersion, v)
    // Same for a ratification that can't be recorded: refuse it before a review is opened for it.
    if (item.ratified) {
      if (!item.ratificationNote) throw new Error('Ratifying needs a note: who approved, when, and through what channel')
      if (!(await canRatify(actor.id, spec.productId))) throw new ForbiddenError(RATIFY_FORBIDDEN)
    }
    let review = await getOpenReview('spec', spec.id)
    if (!review && await isApprovedNow('spec', spec.id)) {
      out.approved = out.alreadyApproved = true
    } else {
      review ??= await requestReview({ subjectType: 'spec', subjectId: spec.id }, actor, { asReviewer: true })
      const me = await db.query.reviewParticipants.findFirst({ where: and(eq(reviewParticipants.reviewId, review.id), eq(reviewParticipants.userId, actor.id)) })
      if (me?.decision === 'approved' && decisionIsCurrent(me.decidedAtVersion, v)) out.alreadyApproved = true
      else await decideReview(review.id, 'approved', item.note, actor, { expectedVersion: item.expectedVersion, ratified: item.ratified, ratificationNote: item.ratificationNote, channel: opts.channel })
      out.approved = true
    }
    const latest = review
      ? await db.query.reviews.findFirst({ where: eq(reviews.id, review.id) })
      : (await db.select().from(reviews).where(and(eq(reviews.subjectType, 'spec'), eq(reviews.subjectId, spec.id))).orderBy(desc(reviews.requestedAt)).limit(1))[0]
    out.reviewId = latest?.id ?? null
    out.reviewState = (latest?.state as ReviewState | undefined) ?? null
    out.retroactive = !!latest?.retroactive
    if (latest && OPEN_STATES.includes(latest.state as ReviewState)) {
      const parts = await db.select({ p: reviewParticipants, name: users.name }).from(reviewParticipants)
        .innerJoin(users, eq(reviewParticipants.userId, users.id)).where(eq(reviewParticipants.reviewId, latest.id))
      const required = parts.some((x) => x.p.required) ? parts.filter((x) => x.p.required) : parts
      out.stillWaitingOn = required.filter((x) => x.p.userId !== actor.id && !(x.p.decision === 'approved' && decisionIsCurrent(x.p.decidedAtVersion, v)))
        .map((x) => ({ userId: x.p.userId, name: x.name }))
    }
    // Requesting the review may have moved a draft into review.
    out.status = (await db.query.specs.findFirst({ where: eq(specs.id, spec.id) }))?.status ?? spec.status
    if (opts.activate && out.status !== 'active' && await isApprovedNow('spec', spec.id)) {
      const { updateSpec } = await import('./specs')
      const updated = await updateSpec(spec.id, { status: 'active', expectedVersion: spec.version }, actor.id, actor.kind ?? 'user', actor.key)
      out.activated = updated.status === 'active'
      out.status = updated.status
    }
  } catch (err) {
    out.error = err instanceof Error ? err.message : 'Something went wrong'
  }
  return out
}

async function requireManageable(reviewId: string, actor: ArtifactActor) {
  const review = await db.query.reviews.findFirst({ where: eq(reviews.id, reviewId) })
  if (!review || (await getProductRole(actor.id, review.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  if (!(await canManageReview(review, actor.id))) throw new ForbiddenError(REVIEW_MANAGE_FORBIDDEN)
  if (!OPEN_STATES.includes(review.state as ReviewState)) throw new Error('This review is closed')
  return review
}

export async function withdrawReview(reviewId: string, actor: ArtifactActor) {
  const review = await requireManageable(reviewId, actor)
  await db.update(reviews).set({ state: 'withdrawn', closedAt: new Date(), closedVia: actor.kind ?? 'user' }).where(eq(reviews.id, reviewId))
  if (review.subjectType === 'spec') {
    await db.update(specs).set({ status: 'draft' }).where(and(eq(specs.id, review.subjectId), eq(specs.status, 'in_review')))
  }
  await logAudit({ entityType: review.subjectType as ReviewSubjectType, entityId: review.subjectId, event: 'review_withdrawn', actor, productId: review.productId,
    payload: { reviewId, title: (await resolveSubject(review.subjectType as ReviewSubjectType, review.subjectId))?.title, ...viaPayload(actor) } })
  return { id: reviewId, state: 'withdrawn' as const }
}

export async function addReviewers(reviewId: string, reviewers: { userId: string; required?: boolean }[], actor: ArtifactActor) {
  const review = await requireManageable(reviewId, actor)
  const pool = new Set((await getReviewerPool(review.productId)).map((u) => u.id))
  const suggestions = await suggestReviewers(review.subjectType as ReviewSubjectType, review.subjectId, review.requestedById ?? undefined)
  const existing = new Set((await db.select({ userId: reviewParticipants.userId }).from(reviewParticipants).where(eq(reviewParticipants.reviewId, reviewId))).map((r) => r.userId))
  const rows = reviewers.filter((r) => pool.has(r.userId) && r.userId !== review.requestedById && !existing.has(r.userId)).map((r) => {
    const s = suggestions.find((x) => x.userId === r.userId)
    return { reviewId, userId: r.userId, reason: s?.reason ?? ('requested' as const), required: r.required ?? s?.required ?? false, addedVia: actor.kind ?? 'user' }
  })
  if (rows.length) await db.insert(reviewParticipants).values(rows).onConflictDoNothing()
  await recomputeReview(reviewId)
  if (rows.length) {
    // Tell only the people just added (the notification rule reads payload.added).
    const subject = await resolveSubject(review.subjectType as ReviewSubjectType, review.subjectId)
    await logAudit({ entityType: review.subjectType as ReviewSubjectType, entityId: review.subjectId, event: 'review_requested', actor, productId: review.productId,
      payload: { title: subject?.title, reviewId, version: subject?.version, reviewers: rows.map((r) => r.userId), added: rows.map((r) => r.userId), ...viaPayload(actor) } })
  }
  return { added: rows.map((r) => r.userId) }
}

/**
 * Take someone off an open review. A review always keeps at least one
 * reviewer (withdraw it instead), and in a guided or gated workflow the
 * reviewers a responsibility made required stay: that's the point of the
 * workflow. Change the responsibility, or the workflow, to change who reviews.
 */
export async function removeReviewer(reviewId: string, userId: string, actor: ArtifactActor) {
  const review = await requireManageable(reviewId, actor)
  const parts = await db.select().from(reviewParticipants).where(eq(reviewParticipants.reviewId, reviewId))
  const target = parts.find((p) => p.userId === userId)
  if (!target) return { removed: userId }
  if (parts.length <= 1) throw new Error('A review needs at least one reviewer. Withdraw the review instead.')
  const { level } = await getWorkflowLevel(review.productId)
  if (level !== 'open' && target.required && target.reason !== 'requested') {
    throw new Error(`This product uses a ${level} review workflow, so a reviewer required by their responsibility can't be removed. Withdraw the review instead, or change the responsibility.`)
  }
  await db.delete(reviewParticipants).where(eq(reviewParticipants.id, target.id))
  await recomputeReview(reviewId)
  // The participant row is gone; the audit log keeps who removed whom, and how.
  await logAudit({ entityType: review.subjectType as ReviewSubjectType, entityId: review.subjectId, event: 'review_reviewer_removed', actor, productId: review.productId,
    payload: { reviewId, userId, title: (await resolveSubject(review.subjectType as ReviewSubjectType, review.subjectId))?.title, ...viaPayload(actor) } })
  return { removed: userId }
}

export type ParticipantView = {
  userId: string
  name: string
  reason: ReviewReason
  required: boolean
  decision: ReviewDecision
  decidedAt: string | null
  decidedAtVersion: number | null
  /** A decision made on an earlier version no longer counts toward the review. */
  outdated: boolean
  /** How the current decision was recorded; null while pending. */
  decidedVia: ReviewVia | null
  /** The API key's name and prefix, copied when an agent recorded it. */
  decidedViaKeyName: string | null
  decidedViaKeyPrefix: string | null
  /** How the current decision was given: voice, chat, cli, ide, or null when not recorded. */
  decidedViaChannel: string | null
  /** The review lens that produced the current decision, when one did. */
  decidedViaLens: ReviewLens | null
  ratified: boolean
  ratificationNote: string | null
  addedVia: ReviewVia | null
}

/** One recorded decision, kept even after the reviewer decides again. */
export type DecisionView = {
  id: string
  userId: string | null
  name: string
  decision: ReviewDecision
  note: string | null
  version: number | null
  via: ReviewVia
  viaKeyName: string | null
  viaKeyPrefix: string | null
  /** How the decision was given: voice, chat, cli, ide, or null when not recorded. */
  viaChannel: string | null
  /** The review lens that produced the decision, when one did. */
  viaLens: ReviewLens | null
  ratified: boolean
  ratificationNote: string | null
  decidedAt: string
}

export type ReviewView = {
  id: string
  subjectType: ReviewSubjectType
  subjectId: string
  subjectVersion: number
  approvedVersion: number | null
  state: ReviewState
  requestedById: string | null
  requestedByName: string | null
  requestedByKind: 'user' | 'agent'
  /** Same as requestedByKind, named to match the other provenance fields. */
  requestedVia: ReviewVia
  requestedViaKeyName: string | null
  requestedViaKeyPrefix: string | null
  closedVia: ReviewVia | null
  /** Opened after the work had started or finished. */
  retroactive: boolean
  /** The request, a counted decision or the withdrawal came through an agent. */
  agentInvolved: boolean
  note: string | null
  dueAt: string | null
  requestedAt: string
  closedAt: string | null
  participants: ParticipantView[]
  /** Every decision recorded on this review, oldest first. */
  decisions: DecisionView[]
}

async function toViews(rows: (typeof reviews.$inferSelect)[], currentVersion: (r: typeof reviews.$inferSelect) => SubjectVersion | null): Promise<ReviewView[]> {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const [parts, history] = await Promise.all([
    db.select({ p: reviewParticipants, name: users.name }).from(reviewParticipants)
      .innerJoin(users, eq(reviewParticipants.userId, users.id)).where(inArray(reviewParticipants.reviewId, ids)),
    db.select({ d: reviewDecisions, name: users.name }).from(reviewDecisions)
      .leftJoin(users, eq(reviewDecisions.userId, users.id)).where(inArray(reviewDecisions.reviewId, ids)).orderBy(reviewDecisions.createdAt),
  ])
  const requesterIds = rows.map((r) => r.requestedById).filter((x): x is string => !!x)
  const names = new Map((requesterIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, requesterIds)) : []).map((u) => [u.id, u.name]))
  return rows.map((r) => {
    const version = currentVersion(r)
    const participants: ParticipantView[] = parts.filter((x) => x.p.reviewId === r.id)
      .map(({ p, name }) => ({
        userId: p.userId, name, reason: p.reason as ReviewReason, required: p.required, decision: p.decision as ReviewDecision,
        decidedAt: p.decidedAt?.toISOString() ?? null, decidedAtVersion: p.decidedAtVersion,
        outdated: p.decision !== 'pending' && OPEN_STATES.includes(r.state as ReviewState) && version !== null && !decisionIsCurrent(p.decidedAtVersion, version),
        decidedVia: p.decision === 'pending' ? null : (p.decidedVia as ReviewVia | null) ?? 'user',
        decidedViaKeyName: p.decidedViaKeyName, decidedViaKeyPrefix: p.decidedViaKeyPrefix, decidedViaChannel: p.decidedViaChannel ?? null, decidedViaLens: p.decidedViaLens ?? null,
        ratified: p.ratified, ratificationNote: p.ratificationNote, addedVia: p.addedVia as ReviewVia | null,
      }))
      .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name))
    const requestedVia = (r.requestedByKind as ReviewVia) ?? 'user'
    return {
      id: r.id, subjectType: r.subjectType as ReviewSubjectType, subjectId: r.subjectId, subjectVersion: r.subjectVersion,
      approvedVersion: r.approvedVersion, state: r.state as ReviewState, requestedById: r.requestedById,
      requestedByName: r.requestedById ? names.get(r.requestedById) ?? null : null, requestedByKind: requestedVia,
      requestedVia, requestedViaKeyName: r.requestedViaKeyName, requestedViaKeyPrefix: r.requestedViaKeyPrefix,
      closedVia: r.closedVia as ReviewVia | null, retroactive: r.retroactive,
      agentInvolved: requestedVia === 'agent' || r.closedVia === 'agent' || participants.some((p) => !p.outdated && p.decidedVia === 'agent'),
      note: r.note, dueAt: r.dueAt, requestedAt: r.requestedAt.toISOString(), closedAt: r.closedAt?.toISOString() ?? null,
      participants,
      decisions: history.filter((x) => x.d.reviewId === r.id).map(({ d, name }) => ({
        id: d.id, userId: d.userId, name: name ?? 'Former member', decision: d.decision as ReviewDecision, note: d.note, version: d.version,
        via: d.via as ReviewVia, viaKeyName: d.viaKeyName, viaKeyPrefix: d.viaKeyPrefix, viaChannel: d.viaChannel ?? null, viaLens: d.viaLens ?? null, ratified: d.ratified, ratificationNote: d.ratificationNote,
        decidedAt: d.createdAt.toISOString(),
      })),
    }
  })
}

export type ReviewSummary = {
  subjectType: ReviewSubjectType
  subjectId: string
  productId: string
  currentVersion: number
  lastApprovedVersion: number | null
  /** The last approval still covers the current content (status-only changes don't count). */
  approvedNow: boolean
  workflowLevel: WorkflowLevel
  current: ReviewView | null
  history: ReviewView[]
  /** How the approval covering the current content was recorded, when one does (for chips and warnings). */
  approval: { agentRecorded: boolean; ratified: boolean; retroactive: boolean; detail: string } | null
  agentDecisions: AgentDecisions
  suggestions: SuggestedReviewer[]
  audience: { id: string; name: string }[]
  viewer: {
    canRequest: boolean
    canManage: boolean
    isReviewer: boolean
    /** On the open review with edit access: may record a decision. */
    canDecide: boolean
    /** May ratify an approval given outside CodePlans. */
    canRatify: boolean
    decision: ReviewDecision | null
    /** Nobody else can see the product, so the viewer reviews their own work. */
    alone: boolean
  }
}

/** Hover text for an approved chip: who approved, and how each approval was recorded. */
function approvalDetail(p: NonNullable<Awaited<ReturnType<typeof approvalProvenance>>>) {
  return p.approvals.map((a) => [a.decidedVia === 'agent' ? `recorded via agent${a.keyName ? ` (key: ${a.keyName})` : ''}` : 'recorded in the app', a.ratified ? 'ratified' : null].filter(Boolean).join(', '))
    .join('; ')
}

/** Everything the review panel on a spec or plan page needs, from the viewer's point of view. */
export async function getReviewSummary(subjectType: ReviewSubjectType, subjectId: string, viewerId: string): Promise<ReviewSummary> {
  const subject = await requireVisible(viewerId, subjectType, subjectId)
  const [rows, role, { level }, approved, pool, v, provenance, agentDecisions, ratifier] = await Promise.all([
    db.select().from(reviews).where(and(eq(reviews.subjectType, subjectType), eq(reviews.subjectId, subjectId))).orderBy(desc(reviews.requestedAt)),
    getProductRole(viewerId, subject.productId),
    getWorkflowLevel(subject.productId),
    lastApprovedVersion(subjectType, subjectId),
    getReviewerPool(subject.productId),
    subjectVersion(subjectType, subjectId),
    approvalProvenance(subjectType, subjectId),
    getAgentDecisions(subject.productId),
    canRatify(viewerId, subject.productId),
  ])
  const views = await toViews(rows, () => v)
  const current = views.find((v) => OPEN_STATES.includes(v.state)) ?? null
  const canWrite = role === 'editor' || role === 'admin'
  const canManage = canWrite && !!current && await canManageReview({ ...current, productId: subject.productId }, viewerId)
  const me = current?.participants.find((p) => p.userId === viewerId)
  return {
    subjectType, subjectId, productId: subject.productId, currentVersion: subject.version, lastApprovedVersion: approved, approvedNow: decisionIsCurrent(approved, v), workflowLevel: level,
    current, history: views.filter((v) => v !== current),
    approval: provenance && { agentRecorded: provenance.agentRecorded, ratified: provenance.ratified, retroactive: provenance.retroactive, detail: approvalDetail(provenance) },
    agentDecisions: agentDecisions.value,
    suggestions: current ? [] : await suggestReviewers(subjectType, subjectId, viewerId),
    audience: pool.filter((u) => u.id !== viewerId),
    viewer: {
      canRequest: canWrite && !current, canManage, isReviewer: !!me, canDecide: canWrite && !!me, canRatify: ratifier,
      decision: me && !me.outdated ? me.decision : me ? 'pending' : null,
      alone: pool.every((u) => u.id === viewerId),
    },
  }
}

export type ReviewListRow = ReviewView & { subjectTitle: string; productId: string }

/** Open reviews in the given products, optionally only where the user is a participant who has not decided at the current version. */
export async function listOpenReviews(viewerId: string, opts: { productIds?: string[]; awaitingUserId?: string; subjectType?: ReviewSubjectType } = {}): Promise<ReviewListRow[]> {
  // No products → nothing to list (and no placeholder id: Postgres rejects non-uuid values).
  if (opts.productIds && !opts.productIds.length) return []
  const rows = await db.select().from(reviews).where(and(
    inArray(reviews.state, OPEN_STATES),
    opts.productIds ? inArray(reviews.productId, opts.productIds) : undefined,
    opts.subjectType ? eq(reviews.subjectType, opts.subjectType) : undefined,
  )).orderBy(desc(reviews.requestedAt))
  const visible: typeof rows = []
  for (const r of rows) if ((await getProductRole(viewerId, r.productId)) !== 'none') visible.push(r)
  const specRows = visible.filter((r) => r.subjectType === 'spec').map((r) => r.subjectId)
  const planRows = visible.filter((r) => r.subjectType === 'code_plan').map((r) => r.subjectId)
  const [specInfo, planInfo] = await Promise.all([
    specRows.length ? db.select({ id: specs.id, title: specs.title }).from(specs).where(inArray(specs.id, specRows)) : [],
    planRows.length ? db.select({ id: codePlans.id, title: codePlans.title }).from(codePlans).where(inArray(codePlans.id, planRows)) : [],
  ])
  const info = new Map([...specInfo, ...planInfo].map((x) => [x.id, x]))
  const versions = new Map<string, SubjectVersion | null>()
  for (const r of visible) versions.set(r.subjectId, await subjectVersion(r.subjectType as ReviewSubjectType, r.subjectId))
  const views = await toViews(visible, (r) => versions.get(r.subjectId) ?? null)
  return views
    .map((v) => ({ ...v, subjectTitle: info.get(v.subjectId)?.title ?? '', productId: visible.find((r) => r.id === v.id)!.productId }))
    .filter((v) => !opts.awaitingUserId || v.participants.some((p) => p.userId === opts.awaitingUserId && (p.decision === 'pending' || p.outdated)))
}

/** Which of these subjects have an open review, and in what state (for list badges). */
export async function openReviewStates(subjectType: ReviewSubjectType, subjectIds: string[]) {
  if (!subjectIds.length) return new Map<string, ReviewState>()
  const rows = await db.select({ subjectId: reviews.subjectId, state: reviews.state }).from(reviews)
    .where(and(eq(reviews.subjectType, subjectType), inArray(reviews.subjectId, subjectIds), inArray(reviews.state, OPEN_STATES)))
  return new Map(rows.map((r) => [r.subjectId, r.state as ReviewState]))
}

/** Approved chips for list rows: subjects an approval covers, and how that approval was recorded. */
export async function approvalChips(subjectType: ReviewSubjectType, subjects: { id: string; version: number }[]) {
  const info = await subjectReviewInfo(subjectType, subjects)
  const out = new Map<string, NonNullable<ReviewSummary['approval']>>()
  for (const s of subjects) {
    if (!info.get(s.id)?.approvedNow) continue
    const p = await approvalProvenance(subjectType, s.id)
    if (p) out.set(s.id, { agentRecorded: p.agentRecorded, ratified: p.ratified, retroactive: p.retroactive, detail: approvalDetail(p) })
  }
  return out
}
