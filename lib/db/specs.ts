import { createdBy, editedBy, viaPayload, type ApiKeyRef, type ArtifactActor } from './attribution'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './index'
import { assets, codePlans, codePlanAssets, products, reviews, specs, specLinks, specEvents, specRevisions, users, workItems, workItemCodePlans } from './schema'
import { productAccessWhere } from './queries'
import { assertCanWrite } from './authz'
import { logAudit } from './audit'
import { bumpPlanRevision, onSubjectRevised, specDeliveries, subjectReviewInfo, type DeliveryState, type SubjectReviewState } from './review-state'
import { assertActivationAllowed } from './workflow'

export const specTargetType = z.enum(['asset', 'work_item', 'code_plan'])
export const specRelationshipType = z.enum(['creates', 'revises', 'references'])
export const specInput = z.object({
  productId: z.string().min(1), title: z.string().trim().min(1).max(500),
  body: z.string().max(500_000), specType: z.string().trim().min(1).max(100),
  area: z.string().trim().max(500).optional(),
  sourceType: z.enum(['native', 'git_import']).default('native'),
  sourceUrl: z.string().url().refine((s) => /^https?:\/\//.test(s), 'Use an HTTP(S) source URL').optional(),
})
export const specUpdateFields = {
  title: z.string().trim().min(1).max(500).optional(),
  specType: z.string().trim().min(1).max(100).optional(),
  area: z.string().trim().max(500).nullable().optional(),
  body: z.string().max(500_000).optional(),
  status: z.enum(['draft', 'in_review', 'active', 'archived']).optional(),
  expectedVersion: z.number().int().positive().optional(),
  changeSummary: z.string().trim().max(500).optional(),
}
export const specUpdateInput = z.object(specUpdateFields).refine((d) => Object.entries(d).some(([key, value]) => key !== 'expectedVersion' && key !== 'changeSummary' && value !== undefined), 'Provide body or status or metadata')
export type SpecTargetType = z.infer<typeof specTargetType>
export type SpecRelationshipType = z.infer<typeof specRelationshipType>
export type Spec = typeof specs.$inferSelect
export type SpecLink = typeof specLinks.$inferSelect
export type SpecDb = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>
export type SpecRevision = typeof specRevisions.$inferSelect

/** Snapshot the spec's content as of its current version. Call inside the writing transaction. */
export async function recordRevision(d: SpecDb, spec: Spec, actor?: ArtifactActor, changeSummary?: string) {
  const [row] = await d.insert(specRevisions).values({
    specId: spec.id, version: spec.version, title: spec.title, body: spec.body, specType: spec.specType,
    area: spec.area, status: spec.status, changeSummary: changeSummary ?? null,
    createdById: actor?.id ?? null, createdByKind: actor ? (actor.kind ?? 'user') : null,
  }).returning()
  return row
}

export async function assertSpecProductAccess(userId: string, productId: string) {
  const [row] = await db.select({ id: products.id }).from(products)
    .where(and(eq(products.id, productId), await productAccessWhere(userId)))
  if (!row) throw new Error('Product not found or not accessible')
}

/** Writes need editor-or-above on the spec's product, not just visibility. */
export async function assertSpecProductWrite(userId: string, productId: string) {
  await assertCanWrite(userId, { productId })
}

export async function requireSpec(id: string, d: SpecDb = db) {
  const [row] = await d.select().from(specs).where(eq(specs.id, id))
  if (!row) throw new Error('Spec not found')
  return row
}

export async function requireSpecTarget(targetType: SpecTargetType, targetId: string, d: SpecDb = db) {
  const table = targetType === 'asset' ? assets : targetType === 'code_plan' ? codePlans : workItems
  const [row] = await d.select({ id: table.id, productId: table.productId }).from(table).where(eq(table.id, targetId))
  if (!row) throw new Error('Spec target not found')
  return row
}

// Used for history and Record. Resolve associations live; freeze them when emitting events.
export async function specAssetAnchors(spec: Spec, links: SpecLink[], d: SpecDb = db) {
  const anchors = new Map<string, { assetId: string; planId?: string; workItemId?: string }>()
  for (const link of links) {
    let candidates: { assetId: string | null; planId?: string; workItemId?: string }[] = []
    if (link.targetType === 'asset') candidates = [{ assetId: link.targetId }]
    if (link.targetType === 'code_plan') {
      candidates = (await d.select({ assetId: codePlanAssets.assetId }).from(codePlanAssets)
        .where(eq(codePlanAssets.codePlanId, link.targetId))).map((r) => ({ ...r, planId: link.targetId }))
    }
    if (link.targetType === 'work_item') {
      candidates = (await d.select({ assetId: workItems.assetId }).from(workItems)
        .where(and(eq(workItems.id, link.targetId), eq(workItems.productId, spec.productId))))
        .map((r) => ({ ...r, workItemId: link.targetId }))
      const viaPlans = await d.select({ assetId: codePlanAssets.assetId, planId: codePlanAssets.codePlanId })
        .from(workItemCodePlans).innerJoin(codePlanAssets, eq(workItemCodePlans.codePlanId, codePlanAssets.codePlanId))
        .where(eq(workItemCodePlans.workItemId, link.targetId))
      candidates.push(...viaPlans.map((r) => ({ ...r, workItemId: link.targetId })))
    }
    for (const candidate of candidates) {
      if (!candidate.assetId || anchors.has(candidate.assetId)) continue
      const [asset] = await d.select({ id: assets.id }).from(assets)
        .where(and(eq(assets.id, candidate.assetId), eq(assets.productId, spec.productId)))
      if (asset) anchors.set(asset.id, { ...candidate, assetId: asset.id })
    }
  }
  return [...anchors.values()]
}

export async function emitSpecEvents(d: SpecDb, spec: Spec, links: SpecLink[], kind: 'spec_linked' | 'spec_updated', fromVersion?: number, noteId?: string) {
  const anchors = await specAssetAnchors(spec, links, d)
  if (!anchors.length) return []
  return d.insert(specEvents).values(anchors.map((a) => ({
    ...a, specId: spec.id, specTitle: spec.title, specType: spec.specType,
    kind, fromVersion, toVersion: spec.version, noteId,
  }))).returning()
}

export async function createSpec(input: z.input<typeof specInput>, userId: string, authorType: 'user' | 'agent' = 'user') {
  const data = specInput.parse(input)
  if (data.sourceType === 'git_import' && !data.sourceUrl) throw new Error('Git imports require sourceUrl')
  await assertSpecProductWrite(userId, data.productId)
  const actor = { id: userId, kind: authorType }
  const row = await db.transaction(async (tx) => {
    // Imports start in review: someone checks the content and classification before it's current intent.
    const status = data.sourceType === 'git_import' ? 'in_review' : 'draft'
    const [created] = await tx.insert(specs).values({ ...data, status, authorType, ...createdBy(actor) }).returning()
    await recordRevision(tx, created, actor)
    return created
  })
  await auditSpec(row, 'created', actor)
  return row
}

/** Spec lifecycle events go to the shared activity stream with the spec's product. */
export async function auditSpec(spec: Pick<Spec, 'id' | 'title' | 'productId' | 'version' | 'specType'>, event: string, actor?: ArtifactActor, payload: Record<string, unknown> = {}) {
  await logAudit({ entityType: 'spec', entityId: spec.id, event, actor, productId: spec.productId,
    payload: { title: spec.title, specType: spec.specType, version: spec.version, ...(actor?.key ? viaPayload(actor) : {}), ...payload } })
}

/** Name the revision for the activity feed: a status change reads differently from an edit. */
export function revisionEvent(before: Pick<Spec, 'status'>, after: Pick<Spec, 'status'>) {
  if (before.status === after.status) return 'revised'
  return after.status === 'active' ? 'activated' : after.status === 'archived' ? 'archived' : 'status_changed'
}

/** What a reviewer reads and a delivery pins: only these create a new version. */
function contentChanges(old: Spec, data: { title?: string; body?: string }) {
  return (data.body !== undefined && data.body !== old.body) || (data.title !== undefined && data.title !== old.title)
}

/**
 * Apply an update. Editing the title or body creates a new version with its
 * full text kept; status, type, area and the import-review flag change in
 * place, so activating or archiving a spec never produces a version whose
 * text is identical to the last. Compare-and-swap on version and status
 * protects concurrent edits and keeps version/event snapshots consistent.
 */
export async function reviseSpec(d: SpecDb, id: string, input: z.input<typeof specUpdateInput>, noteId?: string, actor?: ArtifactActor) {
  const data = specUpdateInput.parse(input)
  const old = await requireSpec(id, d)
  if (old.status === 'superseded') throw new Error('Superseded specs are read-only')
  if (data.expectedVersion !== undefined && old.version !== data.expectedVersion) throw new Error('Spec changed; reload before saving')
  const contentChanged = contentChanges(old, data)
  const detailsChanged = (data.specType !== undefined && data.specType !== old.specType)
    || (data.area !== undefined && (data.area || null) !== (old.area ?? null))
    || (data.status !== undefined && data.status !== old.status)
  if (!contentChanged && !detailsChanged) return { spec: old, events: [], contentChanged: false, changed: false }
  const [row] = await d.update(specs).set({
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.specType !== undefined ? { specType: data.specType } : {}),
    ...(data.area !== undefined ? { area: data.area } : {}),
    ...(data.body !== undefined ? { body: data.body } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...editedBy(actor), ...(contentChanged ? { version: old.version + 1 } : {}), updatedAt: new Date(),
  }).where(and(eq(specs.id, id), eq(specs.version, old.version), eq(specs.status, old.status))).returning()
  if (!row) throw new Error('Spec changed; reload before saving')
  if (!contentChanged) return { spec: row, events: [], contentChanged: false, changed: true }
  await recordRevision(d, row, actor, data.changeSummary)
  const links = await d.select().from(specLinks).where(eq(specLinks.specId, id))
  const events = await emitSpecEvents(d, row, links, 'spec_updated', old.version, noteId)
  return { spec: row, events, contentChanged: true, changed: true }
}

/** The activity-feed name for an update: a lifecycle move, a content revision, or a details change. */
function updateEvent(old: Spec, spec: Spec, contentChanged: boolean) {
  if (old.status !== spec.status) return revisionEvent(old, spec)
  return contentChanged ? 'revised' : 'details_changed'
}

/** `key` is the API key an agent change arrived on; the activated event records it. */
export async function updateSpec(id: string, input: z.input<typeof specUpdateInput>, userId: string, actorKind: 'user' | 'agent' = 'user', key?: ApiKeyRef) {
  const old = await requireSpec(id)
  await assertSpecProductWrite(userId, old.productId)
  const actor: ArtifactActor = { id: userId, kind: actorKind, ...(key ? { key } : {}) }
  if (input.status === 'active' && old.status !== 'active') {
    // A title or body edit in the same change makes a new version, which no approval covers yet.
    const changesContent = (input.title !== undefined && input.title !== old.title) || (input.body !== undefined && input.body !== old.body)
    await assertActivationAllowed({ subjectType: 'spec', subjectId: id, transition: 'activate', actor, changesContent })
  }
  const { spec, contentChanged, changed } = await db.transaction((tx) => reviseSpec(tx, id, input, undefined, actor))
  if (!changed) return spec
  await auditSpec(spec, updateEvent(old, spec, contentChanged), actor, {
    fromVersion: old.version, toVersion: spec.version, fromStatus: old.status, status: spec.status, contentChanged,
  })
  // Only new text can outdate an approval or ask reviewers to look again.
  if (contentChanged) await onSubjectRevised('spec', id, userId)
  return spec
}

/** Change only a spec's lifecycle status. Never creates a version. */
export async function setSpecStatus(id: string, status: 'draft' | 'in_review' | 'active' | 'archived', userId: string, expectedVersion?: number, actorKind: 'user' | 'agent' = 'user') {
  return updateSpec(id, { status, expectedVersion }, userId, actorKind)
}

export async function linkSpecInTransaction(d: SpecDb, specId: string, targetType: SpecTargetType, targetId: string, relationshipType?: SpecRelationshipType) {
  specTargetType.parse(targetType)
  if (relationshipType) specRelationshipType.parse(relationshipType)
  if (targetType !== 'code_plan' && relationshipType) throw new Error('Relationships apply only to code plans')
  const spec = await requireSpec(specId, d)
  const target = await requireSpecTarget(targetType, targetId, d)
  if (target.productId !== spec.productId) throw new Error('Specs and targets must belong to the same product')
  const [created] = await d.insert(specLinks).values({ specId, targetType, targetId,
    relationshipType: targetType === 'code_plan' ? relationshipType ?? 'references' : null,
  }).onConflictDoNothing().returning()
  if (created) {
    await emitSpecEvents(d, spec, [created], 'spec_linked')
    return created
  }
  const [existing] = await d.select().from(specLinks).where(and(eq(specLinks.specId, specId), eq(specLinks.targetType, targetType), eq(specLinks.targetId, targetId)))
  if (targetType === 'code_plan' && relationshipType && existing.relationshipType !== relationshipType) {
    throw new Error('This link has a different relationship; unlink it before changing the relationship')
  }
  return existing
}

export async function linkSpec(specId: string, targetType: SpecTargetType, targetId: string, relationshipType: SpecRelationshipType | undefined, userId: string) {
  const spec = await requireSpec(specId)
  await assertSpecProductWrite(userId, spec.productId)
  const [before] = await db.select({ id: specLinks.id }).from(specLinks)
    .where(and(eq(specLinks.specId, specId), eq(specLinks.targetType, targetType), eq(specLinks.targetId, targetId)))
  const link = await db.transaction((tx) => linkSpecInTransaction(tx, specId, targetType, targetId, relationshipType))
  await auditSpec(spec, 'linked', { id: userId }, { targetType, targetId, relationshipType: link.relationshipType })
  // A plan's linked specs are part of what its review covered.
  if (targetType === 'code_plan' && !before) await bumpPlanRevision(targetId, userId)
  return link
}

export async function unlinkSpec(specLinkId: string, userId: string) {
  const [link] = await db.select().from(specLinks).where(eq(specLinks.id, specLinkId))
  if (!link) throw new Error('Spec link not found')
  const spec = await requireSpec(link.specId)
  await assertSpecProductWrite(userId, spec.productId)
  await db.delete(specLinks).where(eq(specLinks.id, specLinkId))
  await auditSpec(spec, 'unlinked', { id: userId }, { targetType: link.targetType, targetId: link.targetId })
  if (link.targetType === 'code_plan') await bumpPlanRevision(link.targetId, userId)
  return { id: specLinkId }
}

export async function supersedeSpec(oldId: string, newBody: string, title: string | undefined, userId: string, authorType: 'user' | 'agent' = 'user') {
  const old = await requireSpec(oldId)
  await assertSpecProductWrite(userId, old.productId)
  const data = specInput.parse({ ...old, area: old.area ?? undefined, sourceUrl: old.sourceUrl ?? undefined, title: title ?? old.title, body: newBody })
  const actor = { id: userId, kind: authorType }
  const next = await db.transaction(async (tx) => {
    if (old.status === 'superseded' || old.supersededBy) throw new Error('Spec is already superseded')
    const [next] = await tx.insert(specs).values({ ...data, ...createdBy({ id: userId, kind: authorType }), supersedes: oldId, authorType }).returning()
    await recordRevision(tx, next, actor, `Replaces "${old.title}" v${old.version}`)
    const [changed] = await tx.update(specs).set({ status: 'superseded', supersededBy: next.id, ...editedBy({ id: userId, kind: authorType }), updatedAt: new Date() })
      .where(and(eq(specs.id, oldId), eq(specs.version, old.version), isNull(specs.supersededBy))).returning()
    if (!changed) throw new Error('Spec changed; reload before superseding')
    // Preserve old links as history and associate the replacement with the same targets.
    const links = await tx.select().from(specLinks).where(eq(specLinks.specId, oldId))
    for (const link of links) await linkSpecInTransaction(tx, next.id, link.targetType as SpecTargetType, link.targetId, link.relationshipType as SpecRelationshipType | undefined)
    return next
  })
  await auditSpec(old, 'superseded', actor, { supersededBy: next.id })
  // A replaced spec can't be approved any more; its open review ends with it.
  await db.update(reviews).set({ state: 'withdrawn', closedAt: new Date() })
    .where(and(eq(reviews.subjectType, 'spec'), eq(reviews.subjectId, oldId), inArray(reviews.state, ['open', 'changes_requested'])))
  await auditSpec(next, 'created', actor, { supersedes: oldId })
  return next
}

export async function getSpec(id: string, userId: string) {
  const spec = await requireSpec(id)
  await assertSpecProductAccess(userId, spec.productId)
  const links = await db.select().from(specLinks).where(eq(specLinks.specId, id))
  return { ...spec, links }
}

/** Version history, newest first, with author names. Bodies included: specs are small and diffs need them. */
export async function listSpecRevisions(specId: string, userId: string) {
  const spec = await requireSpec(specId)
  await assertSpecProductAccess(userId, spec.productId)
  return db.select({ revision: specRevisions, authorName: users.name }).from(specRevisions)
    .leftJoin(users, eq(specRevisions.createdById, users.id))
    .where(eq(specRevisions.specId, specId)).orderBy(desc(specRevisions.version))
    .then((rows) => rows.map((r) => ({ ...r.revision, authorName: r.authorName })))
}

/** The document as it read at a pinned version, or null when that version predates retention. */
export async function getSpecRevision(specId: string, version: number, userId: string) {
  const spec = await requireSpec(specId)
  await assertSpecProductAccess(userId, spec.productId)
  const [row] = await db.select().from(specRevisions).where(and(eq(specRevisions.specId, specId), eq(specRevisions.version, version)))
  return row ?? null
}

export async function listSpecs(userId: string, filters: { productId?: string; targetType?: SpecTargetType; targetId?: string; specType?: string } = {}) {
  if (!!filters.targetType !== !!filters.targetId) throw new Error('Provide targetType and targetId together')
  const rows = await db.select({ spec: specs }).from(specs).innerJoin(products, eq(specs.productId, products.id))
    .where(and(await productAccessWhere(userId), filters.productId ? eq(specs.productId, filters.productId) : undefined,
      filters.specType ? eq(specs.specType, filters.specType) : undefined)).orderBy(specs.specType, specs.title)
  const links = rows.length ? await db.select().from(specLinks).where(inArray(specLinks.specId, rows.map((r) => r.spec.id))) : []
  return rows.map(({ spec }) => ({ ...spec, links: links.filter((l) => l.specId === spec.id) }))
    .filter((s) => !filters.targetType || s.links.some((l) => l.targetType === filters.targetType && l.targetId === filters.targetId))
}

export const SPEC_STATUSES = ['draft', 'in_review', 'active', 'superseded', 'archived'] as const
export const SUBJECT_REVIEW_STATES = ['none', 'open', 'changes_requested', 'approved', 'stale'] as const satisfies readonly SubjectReviewState[]
export const DELIVERY_STATES = ['not_started', 'in_flight', 'delivered'] as const satisfies readonly DeliveryState[]

export type SpecReviewFilters = {
  status?: (typeof SPEC_STATUSES)[number][]
  reviewState?: SubjectReviewState[]
  deliveryState?: DeliveryState[]
  /** Specs whose current content no approval covers, excluding superseded and archived. */
  needsApproval?: boolean
}

/**
 * listSpecs plus where each spec stands in review and delivery, for a review
 * worklist: review state, whether an approval covers the current content,
 * and how far the linked plans have got.
 */
export async function listSpecsWithReview(userId: string, filters: Parameters<typeof listSpecs>[1] & SpecReviewFilters = {}) {
  const { status, reviewState, deliveryState, needsApproval, ...base } = filters
  const rows = (await listSpecs(userId, base)).filter((s) => !status?.length || (status as string[]).includes(s.status))
  const [info, delivery] = await Promise.all([subjectReviewInfo('spec', rows), specDeliveries(rows.map((s) => s.id))])
  return rows.map((s) => {
    const r = info.get(s.id)!
    const d = delivery.get(s.id)!
    return {
      ...s, reviewState: r.reviewState, reviewId: r.reviewId, agentInvolved: r.agentInvolved, approvedNow: r.approvedNow,
      lastApprovedVersion: r.lastApprovedVersion, deliveryState: d.deliveryState, plans: d.plans,
      needsApproval: !r.approvedNow && s.status !== 'superseded' && s.status !== 'archived',
    }
  }).filter((s) => (!reviewState?.length || reviewState.includes(s.reviewState))
    && (!deliveryState?.length || deliveryState.includes(s.deliveryState))
    && (!needsApproval || s.needsApproval))
}

export async function getAssetSpecs(assetId: string, userId: string) {
  const target = await requireSpecTarget('asset', assetId)
  await assertSpecProductAccess(userId, target.productId)
  const [all, plans, items, viaPlanItems] = await Promise.all([
    listSpecs(userId, { productId: target.productId }),
    db.select({ id: codePlanAssets.codePlanId }).from(codePlanAssets).where(eq(codePlanAssets.assetId, assetId)),
    db.select({ id: workItems.id }).from(workItems).where(eq(workItems.assetId, assetId)),
    db.select({ id: workItemCodePlans.workItemId }).from(workItemCodePlans)
      .innerJoin(codePlanAssets, eq(workItemCodePlans.codePlanId, codePlanAssets.codePlanId)).where(eq(codePlanAssets.assetId, assetId)),
  ])
  const planIds = new Set(plans.map((p) => p.id))
  const itemIds = new Set([...items, ...viaPlanItems].map((i) => i.id))
  return all.filter((s) => s.links.some((l) => l.targetType === 'asset' ? l.targetId === assetId
    : l.targetType === 'code_plan' ? planIds.has(l.targetId) : itemIds.has(l.targetId)))
}

/** A plan/item can acquire an asset after its spec was linked. Record that arrival once. */
export async function refreshSpecAssetLinks(targetType: 'code_plan' | 'work_item', targetId: string) {
  const relatedItems = targetType === 'code_plan'
    ? await db.select({ id: workItemCodePlans.workItemId }).from(workItemCodePlans).where(eq(workItemCodePlans.codePlanId, targetId)) : []
  const links = await db.select().from(specLinks).where(or(
    and(eq(specLinks.targetType, targetType), eq(specLinks.targetId, targetId)),
    relatedItems.length ? and(eq(specLinks.targetType, 'work_item'), inArray(specLinks.targetId, relatedItems.map((r) => r.id))) : undefined,
  ))
  if (!links.length) return
  await db.transaction(async (tx) => {
    for (const specId of new Set(links.map((l) => l.specId))) {
      const spec = await requireSpec(specId, tx)
      const anchors = await specAssetAnchors(spec, links.filter((l) => l.specId === specId), tx)
      const previous = await tx.select({ assetId: specEvents.assetId }).from(specEvents)
        .where(and(eq(specEvents.specId, specId), eq(specEvents.kind, 'spec_linked')))
      const missing = anchors.filter((a) => !previous.some((p) => p.assetId === a.assetId))
      if (missing.length) await tx.insert(specEvents).values(missing.map((a) => ({
        ...a, specId, specTitle: spec.title, specType: spec.specType, kind: 'spec_linked', toVersion: spec.version,
      })))
    }
  })
}
