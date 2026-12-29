// Changes to an asset's record: filed as proposals, then accepted or rejected
// by a person. Agents only ever file; a person's own choice (in the app, or
// stated to an agent) goes through recordDecidedChanges or
// decideRecordProposals. Accepting is one transaction: the capability, its
// deliveries and the proposal change together or not at all.
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from './index'
import { createdBy, editedBy, viaPayload, type ArtifactActor } from './attribution'
import { logAudit } from './audit'
import {
  AlreadyRecordedError, RecordChangeError, decidedWorkItems, defaultPinnedVersions, deliverWorkItem, pendingProposalFor, removedDescription, type Tx,
} from './capability-deliveries'
import {
  assetCapabilities, assetCapabilityDeliveries, assets, codePlans, recordProposalItems, recordProposals, specLinks, specs, users, workItemCodePlans, workItems,
} from './schema'
import { sameCommit, type RecordChange, type RecordChangeKind, type RecordEvidence, type RecordProposalStatus } from '@/lib/record-changes'

type ProposalRow = typeof recordProposals.$inferSelect
type CapabilityRow = typeof assetCapabilities.$inferSelect

/** Where changes may land: one asset, or any asset of a product. */
export type RecordScope = { assetId: string } | { productId: string }

export type RecordChangeResult = {
  /** Position in the submitted list. */
  index: number
  kind: RecordChangeKind
  outcome: 'filed' | 'accepted' | 'already_pending' | 'already_rejected' | 'already_recorded' | 'error'
  proposalId?: string
  capabilityId?: string
  title?: string
  /** Why an earlier proposal was rejected. */
  reason?: string
  error?: string
  /** Items the record already accounts for, left out of this change. */
  skippedWorkItemIds?: string[]
}

export type RecordDecision = {
  proposalId: string
  decision: 'accept' | 'reject'
  /** Changes made while reviewing, applied before accepting. */
  edits?: Partial<Pick<RecordChange, 'title' | 'description' | 'area' | 'summary' | 'specId' | 'specVersion'>>
  /** Why it was rejected. */
  reason?: string
  /** The revision of the capability the reviewer saw. Needed when it changed after the proposal was filed. */
  capabilityRevision?: number
}

export type RecordDecisionResult = {
  proposalId: string
  outcome: 'accepted' | 'rejected' | 'already_decided' | 'changed' | 'error'
  status?: RecordProposalStatus
  capabilityId?: string
  error?: string
  /** With `changed`: the core feature as it reads now. */
  current?: { title: string; description: string; area?: string; revision: number }
}

const CHANGED_MESSAGE = 'The core feature changed after this was proposed. Check its current text, then confirm again.'

/** The capability moved on since the proposal was written. */
class CapabilityChangedError extends RecordChangeError {
  constructor(readonly capability: CapabilityRow) {
    super(CHANGED_MESSAGE)
  }
}

/** Someone edited it, or work was delivered to it, after the last check. That check no longer settles it. */
export const changedSinceCheck = (c: Pick<CapabilityRow, 'verifiedAt' | 'updatedAt'>) => !!c.verifiedAt && c.updatedAt > c.verifiedAt

const normalized = (title: string) => title.trim().toLowerCase().replace(/\s+/g, ' ')

// ── Checking a change ────────────────────────────────────────────────────────

type CheckedChange = { change: RecordChange; assetId: string; itemIds: string[]; itemTitle?: string; capability?: CapabilityRow }

/** Everything that can be said about a change before touching the record. */
async function checkChange(scope: RecordScope, change: RecordChange): Promise<CheckedChange> {
  const itemIds = [...new Set(change.workItemIds ?? [])]
  const needsItems = change.kind === 'improve' || change.kind === 'no_change'
  if (needsItems && !itemIds.length) throw new RecordChangeError(`${change.kind} needs the work items behind it (workItemIds).`)
  if (itemIds.length && !needsItems && change.kind !== 'add') throw new RecordChangeError(`${change.kind} doesn't take work items. Use improve or add for delivered work.`)

  const items = itemIds.length ? await db.select().from(workItems).where(inArray(workItems.id, itemIds)) : []
  if (items.length !== itemIds.length) throw new RecordChangeError('Work item not found')
  const productAsset = 'productId' in scope ? null : await db.query.assets.findFirst({ where: eq(assets.id, scope.assetId) })
  const productId = 'productId' in scope ? scope.productId : productAsset?.productId
  for (const item of items) {
    if (item.productId !== productId) throw new RecordChangeError('Work item not found')
    if (item.type !== 'feature' && item.type !== 'enhancement') {
      throw new RecordChangeError(`"${item.title}" is not a feature or enhancement. Bugs and tech debt stay in their own lists.`)
    }
    if (!item.assetId) throw new RecordChangeError(`"${item.title}" has no asset. Set one first.`)
  }
  const itemAssets = new Set(items.map((i) => i.assetId!))
  if (itemAssets.size > 1) throw new RecordChangeError('The work items are on different assets. File one change per asset.')

  const needsCapability = change.kind !== 'add' && change.kind !== 'no_change'
  const capability = needsCapability && change.capabilityId
    ? await db.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, change.capabilityId) })
    : undefined
  if (needsCapability && !capability) throw new RecordChangeError(change.capabilityId ? 'Core feature not found' : `${change.kind} needs a capabilityId.`)

  const assetId = [...itemAssets][0] ?? capability?.assetId ?? change.assetId ?? ('assetId' in scope ? scope.assetId : undefined)
  if (!assetId) throw new RecordChangeError('Say which asset this is about (assetId).')
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) })
  if (!asset || asset.productId !== productId || ('assetId' in scope && scope.assetId !== assetId)) throw new RecordChangeError('That is not on this asset.')
  if (capability && capability.assetId !== assetId) throw new RecordChangeError('The core feature must be on the work item\'s asset.')
  if (capability && capability.status !== 'active') throw new RecordChangeError(`"${capability.title}" is no longer in the record.`)

  const evidence = change.evidence ?? {}
  if (change.kind === 'add' && !itemIds.length) {
    if (!change.title) throw new RecordChangeError('A new core feature with no work items needs a title.')
    if (!evidence.commit) throw new RecordChangeError('A new core feature needs a delivered work item, or the commit of the code that shows it (evidence.commit).')
  }
  if (change.kind === 'verify' && !evidence.commit) throw new RecordChangeError('verify needs the commit that was read (evidence.commit).')
  if (change.kind === 'update' && change.title === undefined && change.description === undefined && change.area === undefined) {
    throw new RecordChangeError('update needs a new title, description or area.')
  }
  if ((change.kind === 'update' || change.kind === 'remove') && !evidence.note && !evidence.commit && !evidence.files?.length && !change.summary) {
    throw new RecordChangeError(`${change.kind} needs a reason: a summary or evidence.`)
  }
  if (change.correctsCheck) {
    if (change.kind !== 'update' && change.kind !== 'remove') throw new RecordChangeError('correctsCheck only goes with update or remove.')
    if (!evidence.commit || !evidence.files?.length || !evidence.note) {
      throw new RecordChangeError('correctsCheck needs evidence: the commit, the files that show it, and a note on what the last check missed.')
    }
  }
  await checkSpec(change.specId, itemIds)
  return { change, assetId, itemIds, itemTitle: itemIds.length ? items.find((i) => i.id === itemIds[0])!.title : undefined, capability }
}

/** The spec a delivery pins has to be linked to one of its work items. */
async function checkSpec(specId: string | undefined, itemIds: string[]) {
  if (!specId) return
  const link = itemIds.length ? await db.query.specLinks.findFirst({
    where: and(eq(specLinks.specId, specId), eq(specLinks.targetType, 'work_item'), inArray(specLinks.targetId, itemIds)),
  }) : undefined
  if (!link) throw new RecordChangeError('That spec is not linked to the work item.')
}

const titleOf = (c: CheckedChange) => c.capability?.title ?? c.change.title ?? c.itemTitle

/** A pending or rejected proposal this change repeats, or the record entry that already says it. */
async function repeatOf(c: CheckedChange): Promise<Omit<RecordChangeResult, 'index' | 'kind'> | null> {
  const { change, itemIds, capability } = c
  const pending = (p: { id: string }) => ({ outcome: 'already_pending' as const, proposalId: p.id, title: titleOf(c) })
  const proposed = itemIds.length ? [...(await pendingProposalFor(itemIds)).values()][0] : undefined
  if (proposed) return pending({ id: proposed })

  // This text was already checked at this commit, and nothing has changed it since.
  if (capability && change.kind !== 'improve' && !change.correctsCheck && sameCommit(capability.verifiedCommit, change.evidence?.commit) && !changedSinceCheck(capability)) {
    return { outcome: 'already_recorded', capabilityId: capability!.id, title: capability!.title }
  }
  const newCapability = change.kind === 'add' && !itemIds.length
  if (newCapability) {
    const active = await db.select({ id: assetCapabilities.id, title: assetCapabilities.title }).from(assetCapabilities)
      .where(and(eq(assetCapabilities.assetId, c.assetId), eq(assetCapabilities.status, 'active')))
    const same = active.find((a) => normalized(a.title) === normalized(change.title!))
    if (same) return { outcome: 'already_recorded', capabilityId: same.id, title: same.title }
  }

  const earlier = (await db.select().from(recordProposals).where(and(
    eq(recordProposals.assetId, c.assetId), eq(recordProposals.kind, change.kind), inArray(recordProposals.status, ['pending', 'rejected']),
    capability ? eq(recordProposals.capabilityId, capability.id) : undefined,
  )).orderBy(desc(recordProposals.createdAt)))
  if (!earlier.length) return null
  const links = await db.select().from(recordProposalItems).where(inArray(recordProposalItems.proposalId, earlier.map((p) => p.id)))
  const same = earlier.filter((p) => {
    const ids = links.filter((l) => l.proposalId === p.id).map((l) => l.workItemId)
    if (itemIds.length) return ids.some((id) => itemIds.includes(id))
    return newCapability ? !!p.title && normalized(p.title) === normalized(change.title!) : true
  })
  const open = same.find((p) => p.status === 'pending')
  if (open) return pending(open)
  // Rejected once: only code nobody has judged yet reopens the question.
  const commit = change.evidence?.commit
  if (!same.length || (commit && !same.some((p) => sameCommit(p.evidence.commit, commit)))) return null
  return { outcome: 'already_rejected', proposalId: same[0].id, title: titleOf(c), ...(same[0].reason ? { reason: same[0].reason } : {}) }
}

// ── Writing ──────────────────────────────────────────────────────────────────

type Context = { codePlanId?: string; channel?: string }

const textOf = (change: Partial<RecordChange>) => ({
  title: change.title, description: change.description, area: change.area, summary: change.summary, specId: change.specId, specVersion: change.specVersion,
})

async function insertProposal(tx: Tx, c: CheckedChange, itemIds: string[], actor: ArtifactActor | undefined, ctx: Context) {
  const [row] = await tx.insert(recordProposals).values({
    ...createdBy(actor),
    assetId: c.assetId,
    kind: c.change.kind,
    capabilityId: c.capability?.id,
    capabilityRevision: c.capability ? c.change.capabilityRevision ?? c.capability.revision : undefined,
    ...textOf(c.change),
    codePlanId: ctx.codePlanId,
    evidence: c.change.evidence ?? {},
  }).returning()
  if (itemIds.length) await tx.insert(recordProposalItems).values(itemIds.map((workItemId, position) => ({ proposalId: row.id, workItemId, position })))
  return row
}

const itemsOf = async (conn: Pick<typeof db, 'select'>, proposalId: string) =>
  (await conn.select({ id: recordProposalItems.workItemId }).from(recordProposalItems).where(eq(recordProposalItems.proposalId, proposalId)).orderBy(recordProposalItems.position)).map((r) => r.id)

async function deliveredAmong(conn: Pick<typeof db, 'select'>, itemIds: string[]) {
  if (!itemIds.length) return new Set<string>()
  return new Set((await conn.select({ id: assetCapabilityDeliveries.workItemId }).from(assetCapabilityDeliveries)
    .where(inArray(assetCapabilityDeliveries.workItemId, itemIds))).map((r) => r.id!))
}

/** Apply a pending proposal to the record and mark it accepted. Throws RecordChangeError to roll everything back. */
async function accept(tx: Tx, proposal: ProposalRow, itemIds: string[], pins: Map<string, number | null>, seenRevision: number | undefined, actor: ArtifactActor | undefined, channel?: string) {
  let capability = proposal.capabilityId
    ? await tx.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, proposal.capabilityId) })
    : undefined
  if (proposal.kind !== 'add' && proposal.kind !== 'no_change') {
    if (!capability || capability.status !== 'active') throw new RecordChangeError('The core feature is no longer in the record. Reject this proposal.')
    if (capability.revision !== (seenRevision ?? proposal.capabilityRevision)) throw new CapabilityChangedError(capability)
  }
  const delivered = await deliveredAmong(tx, itemIds)
  const open = itemIds.filter((id) => !delivered.has(id))
  if (itemIds.length && !open.length) throw new RecordChangeError('Its work items are already in the record.')

  const now = new Date()
  const commit = proposal.evidence.commit
  const verified = commit ? { verifiedAt: now, verifiedCommit: commit } : {}
  const seen = capability
  const revise = async (id: string, set: Partial<typeof assetCapabilities.$inferInsert>, textChanged: boolean) => {
    // Only over the text that was checked above: someone may have saved a change since.
    const [row] = await tx.update(assetCapabilities)
      .set({ ...set, ...(textChanged ? { revision: sql`${assetCapabilities.revision} + 1` } : {}), ...editedBy(actor), updatedAt: now })
      .where(and(eq(assetCapabilities.id, id), seen ? eq(assetCapabilities.revision, seen.revision) : undefined)).returning()
    if (!row) throw new RecordChangeError(CHANGED_MESSAGE)
    return row
  }
  const text = {
    ...(proposal.title !== null ? { title: proposal.title } : {}),
    ...(proposal.description !== null ? { description: proposal.description } : {}),
    ...(proposal.area !== null ? { area: proposal.area.trim() || null } : {}),
  }

  if (proposal.kind === 'add' || proposal.kind === 'improve') {
    for (const [i, workItemId] of open.entries()) {
      const done = await deliverWorkItem(tx, {
        workItemId, pins,
        capabilityId: capability?.id,
        title: proposal.title ?? undefined, description: proposal.description ?? undefined, area: proposal.area ?? undefined,
        // One summary can't describe several items; those use their own titles.
        summary: open.length === 1 || (proposal.kind === 'add' && i === 0) ? proposal.summary ?? undefined : undefined,
        specId: proposal.specId ?? undefined, specVersion: proposal.specVersion ?? undefined,
        allowAmbiguousSpec: itemIds.length > 1,
        codePlanId: proposal.codePlanId ?? undefined,
      }, actor)
      capability = done.capability
    }
  }
  switch (proposal.kind) {
    case 'add':
      if (!itemIds.length) {
        ;[capability] = await tx.insert(assetCapabilities).values({
          ...createdBy(actor), assetId: proposal.assetId, title: proposal.title!, description: proposal.description ?? '',
          area: proposal.area?.trim() || undefined, source: 'reconciled', createdAt: now, updatedAt: now, ...verified,
        }).returning()
      } else if (commit) capability = await revise(capability!.id, verified, false)
      break
    case 'improve':
      // New text written from the code counts as a check. Without it, only the delivery was looked at.
      if (Object.keys(text).length) capability = await revise(capability!.id, { ...text, ...(proposal.description !== null ? verified : {}) }, true)
      break
    case 'update':
      capability = await revise(capability!.id, { ...text, ...verified }, true)
      break
    case 'verify':
      capability = await revise(capability!.id, verified, false)
      break
    case 'remove': {
      const why = proposal.summary ?? proposal.evidence.note
      capability = await revise(capability!.id, {
        status: 'removed', removedAt: now, ...(why ? { description: removedDescription(capability!.description, why) } : {}),
      }, true)
      break
    }
    case 'no_change': {
      const rows = await tx.select().from(workItems).where(inArray(workItems.id, open))
      const unresolved = rows.find((r) => r.status !== 'resolved')
      if (unresolved) throw new RecordChangeError(`Resolve "${unresolved.title}" first. The record holds delivered work only.`)
    }
  }

  const [row] = await tx.update(recordProposals).set({
    status: 'accepted', capabilityId: capability?.id, decidedAt: now, decidedById: actor?.id, decidedByKind: actor ? actor.kind ?? 'user' : null,
    channel, ...editedBy(actor),
  }).where(and(eq(recordProposals.id, proposal.id), eq(recordProposals.status, 'pending'))).returning()
  if (!row) throw new RecordChangeError('Someone already decided this proposal.')
  await settleOthers(tx, open, proposal.id, actor)
  return { proposal: row, capability, itemIds: open }
}

/** Close pending proposals whose items have all been decided some other way. */
async function settleOthers(tx: Tx, itemIds: string[], acceptedId: string, actor: ArtifactActor | undefined) {
  if (!itemIds.length) return
  const touched = await tx.selectDistinct({ id: recordProposals.id }).from(recordProposalItems)
    .innerJoin(recordProposals, eq(recordProposalItems.proposalId, recordProposals.id))
    .where(and(inArray(recordProposalItems.workItemId, itemIds), eq(recordProposals.status, 'pending')))
  for (const { id } of touched) {
    if (id === acceptedId) continue
    const ids = await itemsOf(tx, id)
    const delivered = await deliveredAmong(tx, ids)
    if (ids.some((x) => !delivered.has(x) && !itemIds.includes(x))) continue
    await tx.update(recordProposals).set({
      status: 'rejected', reason: 'Its work items were recorded another way.', decidedAt: new Date(),
      decidedById: actor?.id, decidedByKind: actor ? actor.kind ?? 'user' : null, ...editedBy(actor),
    }).where(eq(recordProposals.id, id))
  }
}

const ACCEPTED_EVENTS: Record<RecordChangeKind, string> = {
  add: 'capability_graduated', improve: 'capability_improved', update: 'capability_updated', remove: 'capability_removed',
  verify: 'capability_verified', no_change: 'record_no_change',
}

async function auditAccepted(done: Awaited<ReturnType<typeof accept>>, title: string | undefined, actor?: ArtifactActor) {
  const { proposal, capability } = done
  await logAudit({
    entityType: 'asset', entityId: proposal.assetId, actor, event: ACCEPTED_EVENTS[proposal.kind],
    payload: {
      title: capability?.title ?? title, proposalId: proposal.id, capabilityId: capability?.id, workItemIds: done.itemIds,
      ...(proposal.summary ? { summary: proposal.summary } : {}), ...(proposal.channel ? { channel: proposal.channel } : {}), ...(actor ? viaPayload(actor) : {}),
    },
  })
}

/** Two people recording the same item at once: the loser sees a plain message. */
function changeError(e: unknown): string {
  if (e instanceof RecordChangeError) return e.message
  if (e instanceof AlreadyRecordedError) return 'Its work items were just recorded by someone else.'
  throw e
}

/**
 * File changes as pending proposals. Nothing in the record changes. A change
 * that repeats a pending or rejected proposal, or something already recorded,
 * isn't filed again: its result says what happened to the earlier one.
 */
export async function proposeRecordChanges(scope: RecordScope, changes: RecordChange[], actor: ArtifactActor, ctx: Context = {}): Promise<RecordChangeResult[]> {
  const results: RecordChangeResult[] = []
  for (const [index, change] of changes.entries()) {
    const base = { index, kind: change.kind }
    try {
      const checked = await checkChange(scope, change)
      const decided = await decidedWorkItems(checked.itemIds)
      const open = checked.itemIds.filter((id) => !decided.has(id))
      if (checked.itemIds.length && !open.length) {
        const [row] = await db.select({ id: assetCapabilityDeliveries.capabilityId }).from(assetCapabilityDeliveries)
          .where(inArray(assetCapabilityDeliveries.workItemId, checked.itemIds)).limit(1)
        results.push({ ...base, outcome: 'already_recorded', title: titleOf(checked), ...(row ? { capabilityId: row.id } : {}) })
        continue
      }
      const repeat = await repeatOf({ ...checked, itemIds: open })
      if (repeat) { results.push({ ...base, ...repeat }); continue }
      const row = await db.transaction((tx) => insertProposal(tx, checked, open, actor, ctx))
      await logAudit({ entityType: 'asset', entityId: row.assetId, actor, event: 'record_change_proposed',
        payload: { title: titleOf(checked), proposalId: row.id, kind: row.kind, ...viaPayload(actor) } })
      results.push({ ...base, outcome: 'filed', proposalId: row.id, title: titleOf(checked),
        ...(decided.size ? { skippedWorkItemIds: [...decided] } : {}) })
    } catch (e) {
      results.push({ ...base, outcome: 'error', error: changeError(e) })
    }
  }
  return results
}

/**
 * Write changes a person has just decided on. Each is kept as an accepted
 * proposal, so the decision has the same trail as a reviewed one. A pending
 * proposal for the same change is accepted with the person's text; other
 * pending proposals about the same items are closed.
 */
export async function recordDecidedChanges(scope: RecordScope, changes: RecordChange[], actor: ArtifactActor, ctx: Context = {}): Promise<RecordChangeResult[]> {
  const results: RecordChangeResult[] = []
  const rewritten = new Set<string>()
  for (const [index, change] of changes.entries()) {
    const base = { index, kind: change.kind }
    try {
      const checked = await checkChange(scope, change)
      // Someone may record an item they earlier said changed nothing, but not decide "no change" twice.
      const decided = change.kind === 'no_change' ? await decidedWorkItems(checked.itemIds) : await deliveredAmong(db, checked.itemIds)
      const open = checked.itemIds.filter((id) => !decided.has(id))
      if (checked.itemIds.length && !open.length) {
        results.push({ ...base, outcome: 'already_recorded', title: titleOf(checked) })
        continue
      }
      const rewrites = checked.capability && [change.title, change.description, change.area].some((v) => v !== undefined)
      if (rewrites && rewritten.has(checked.capability!.id)) {
        throw new RecordChangeError(`Another change in this call already rewrote "${checked.capability!.title}". Put both work items in one change.`)
      }
      const pins = await defaultPinnedVersions(open)
      const done = await db.transaction(async (tx) => {
        const row = await matchingPending(tx, checked, open)
        const proposal = row
          ? (await tx.update(recordProposals).set({
              // Exactly what the person submitted: text they left out isn't applied.
              ...Object.fromEntries(Object.entries(textOf(change)).map(([k, v]) => [k, v ?? null])), codePlanId: row.codePlanId ?? ctx.codePlanId,
              ...(checked.capability ? { capabilityRevision: change.capabilityRevision ?? checked.capability.revision } : {}),
            }).where(eq(recordProposals.id, row.id)).returning())[0]
          : await insertProposal(tx, checked, open, actor, ctx)
        return accept(tx, proposal, open, pins, undefined, actor, ctx.channel)
      })
      if (rewrites) rewritten.add(checked.capability!.id)
      await auditAccepted(done, titleOf(checked), actor)
      results.push({ ...base, outcome: 'accepted', proposalId: done.proposal.id, capabilityId: done.capability?.id, title: done.capability?.title ?? titleOf(checked),
        ...(decided.size ? { skippedWorkItemIds: [...decided] } : {}) })
    } catch (e) {
      results.push({ ...base, outcome: 'error', error: changeError(e) })
    }
  }
  return results
}

/** The pending proposal that says the same thing: same kind, core feature and items. */
async function matchingPending(tx: Tx, c: CheckedChange, itemIds: string[]) {
  if (!itemIds.length) return undefined
  const rows = await tx.select({ proposal: recordProposals }).from(recordProposals)
    .innerJoin(recordProposalItems, eq(recordProposalItems.proposalId, recordProposals.id))
    .where(and(eq(recordProposalItems.workItemId, itemIds[0]), eq(recordProposals.status, 'pending'), eq(recordProposals.kind, c.change.kind)))
  for (const { proposal } of rows) {
    if (proposal.capabilityId !== (c.capability?.id ?? null)) continue
    const ids = await itemsOf(tx, proposal.id)
    if (ids.length === itemIds.length && ids.every((id) => itemIds.includes(id))) return proposal
  }
  return undefined
}

/** Record a person's decisions on proposals. Each stands alone: one failing doesn't undo the others. */
export async function decideRecordProposals(decisions: RecordDecision[], actor: ArtifactActor, ctx: Pick<Context, 'channel'> = {}): Promise<RecordDecisionResult[]> {
  const results: RecordDecisionResult[] = []
  for (const d of decisions) {
    const { proposalId } = d
    const proposal = await db.query.recordProposals.findFirst({ where: eq(recordProposals.id, proposalId) })
    if (!proposal) { results.push({ proposalId, outcome: 'error', error: 'Proposal not found' }); continue }
    if (proposal.status !== 'pending') {
      results.push({ proposalId, outcome: 'already_decided', status: proposal.status, capabilityId: proposal.capabilityId ?? undefined })
      continue
    }
    const itemIds = await itemsOf(db, proposalId)
    if (d.decision === 'reject') {
      const [row] = await db.update(recordProposals).set({
        status: 'rejected', reason: d.reason?.trim() || null, decidedAt: new Date(), decidedById: actor.id, decidedByKind: actor.kind ?? 'user',
        channel: ctx.channel, ...editedBy(actor),
      }).where(and(eq(recordProposals.id, proposalId), eq(recordProposals.status, 'pending'))).returning()
      if (!row) { results.push({ proposalId, outcome: 'already_decided' }); continue }
      await logAudit({ entityType: 'asset', entityId: row.assetId, actor, event: 'record_change_rejected',
        payload: { title: await proposalTitle(row, itemIds), proposalId, kind: row.kind, ...(row.reason ? { reason: row.reason } : {}), ...viaPayload(actor) } })
      results.push({ proposalId, outcome: 'rejected', status: 'rejected' })
      continue
    }
    try {
      await checkSpec(d.edits?.specId, itemIds)
      const pins = await defaultPinnedVersions(itemIds)
      const done = await db.transaction(async (tx) => {
        const edits = Object.fromEntries(Object.entries(textOf(d.edits ?? {})).filter(([, v]) => v !== undefined))
        const row = Object.keys(edits).length
          ? (await tx.update(recordProposals).set(edits).where(eq(recordProposals.id, proposalId)).returning())[0]
          : proposal
        return accept(tx, row, itemIds, pins, d.capabilityRevision, actor, ctx.channel)
      })
      await auditAccepted(done, await proposalTitle(done.proposal, itemIds), actor)
      results.push({ proposalId, outcome: 'accepted', status: 'accepted', capabilityId: done.capability?.id })
    } catch (e) {
      if (e instanceof CapabilityChangedError) {
        const { title, description, area, revision } = e.capability
        results.push({ proposalId, outcome: 'changed', error: e.message, current: { title, description, area: area ?? undefined, revision } })
      } else results.push({ proposalId, outcome: 'error', error: changeError(e) })
    }
  }
  return results
}

async function proposalTitle(p: ProposalRow, itemIds: string[]) {
  if (p.capabilityId) {
    const c = await db.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, p.capabilityId) })
    if (c) return c.title
  }
  if (p.title) return p.title
  return itemIds.length ? (await db.query.workItems.findFirst({ where: eq(workItems.id, itemIds[0]) }))?.title : undefined
}

// ── Reading ──────────────────────────────────────────────────────────────────

export type RecordProposal = {
  id: string
  assetId: string
  assetName: string
  kind: RecordChangeKind
  status: RecordProposalStatus
  /** The core feature it is about, else the proposed title, else the first item's. */
  subject: string
  title?: string
  description?: string
  area?: string
  summary?: string
  /** The core feature as it reads now. */
  capability?: { id: string; title: string; description: string; area?: string; status: 'active' | 'removed'; revision: number }
  /** The core feature's text changed after this was proposed. */
  capabilityChanged: boolean
  workItems: { id: string; title: string; status: string }[]
  codePlan?: { id: string; title: string }
  spec?: { id: string; title: string; version?: number }
  /** While pending: specs linked to its work items. With more than one and no `spec`, someone has to choose. */
  linkedSpecs?: { id: string; title: string; version: number }[]
  evidence: RecordEvidence
  proposedBy?: string
  proposedByKind?: 'user' | 'agent'
  createdAt: string
  decidedBy?: string
  decidedByKind?: 'user' | 'agent'
  decidedAt?: string
  reason?: string
  channel?: string
}

/** Proposals on the given assets, newest first. The caller has already checked access. */
export async function listRecordProposals(assetIds: string[], status?: RecordProposalStatus): Promise<RecordProposal[]> {
  if (!assetIds.length) return []
  // id first: Drizzle reads a left-joined row as missing when its first column is null.
  const capability = {
    id: assetCapabilities.id, title: assetCapabilities.title, description: assetCapabilities.description, area: assetCapabilities.area,
    status: assetCapabilities.status, revision: assetCapabilities.revision,
  }
  const rows = await db.select({ p: recordProposals, assetName: assets.name, capability, planTitle: codePlans.title, specTitle: specs.title })
    .from(recordProposals)
    .innerJoin(assets, eq(recordProposals.assetId, assets.id))
    .leftJoin(assetCapabilities, eq(recordProposals.capabilityId, assetCapabilities.id))
    .leftJoin(codePlans, eq(recordProposals.codePlanId, codePlans.id))
    .leftJoin(specs, eq(recordProposals.specId, specs.id))
    .where(and(inArray(recordProposals.assetId, assetIds), status ? eq(recordProposals.status, status) : undefined))
    .orderBy(desc(recordProposals.createdAt))
  if (!rows.length) return []
  const pendingIds = rows.filter((r) => r.p.status === 'pending').map((r) => r.p.id)
  const [links, linkedSpecs, people] = await Promise.all([
    db.select({ proposalId: recordProposalItems.proposalId, id: workItems.id, title: workItems.title, status: workItems.status }).from(recordProposalItems)
      .innerJoin(workItems, eq(recordProposalItems.workItemId, workItems.id)).where(inArray(recordProposalItems.proposalId, rows.map((r) => r.p.id)))
      .orderBy(recordProposalItems.position),
    pendingIds.length ? db.selectDistinct({ proposalId: recordProposalItems.proposalId, id: specs.id, title: specs.title, version: specs.version }).from(recordProposalItems)
      .innerJoin(specLinks, and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, recordProposalItems.workItemId)))
      .innerJoin(specs, eq(specLinks.specId, specs.id)).where(inArray(recordProposalItems.proposalId, pendingIds)) : [],
    db.select({ id: users.id, name: users.name }).from(users)
      .where(inArray(users.id, [...new Set(rows.flatMap((r) => [r.p.createdById, r.p.decidedById]).filter((x): x is string => !!x))])),
  ])
  const name = new Map(people.map((u) => [u.id, u.name]))
  return rows.map(({ p, assetName, capability: c, planTitle, specTitle }) => {
    const items = links.filter((l) => l.proposalId === p.id).map(({ id, title, status }) => ({ id, title, status }))
    return {
      id: p.id, assetId: p.assetId, assetName, kind: p.kind, status: p.status,
      subject: c?.title ?? p.title ?? items[0]?.title ?? 'A deleted work item',
      title: p.title ?? undefined, description: p.description ?? undefined, area: p.area ?? undefined, summary: p.summary ?? undefined,
      ...(c ? { capability: { id: c.id, title: c.title, description: c.description, area: c.area ?? undefined, status: c.status as 'active' | 'removed', revision: c.revision } } : {}),
      capabilityChanged: p.status === 'pending' && !!c && p.capabilityRevision !== null && c.revision !== p.capabilityRevision,
      workItems: items,
      ...(p.codePlanId && planTitle ? { codePlan: { id: p.codePlanId, title: planTitle } } : {}),
      ...(p.specId && specTitle ? { spec: { id: p.specId, title: specTitle, version: p.specVersion ?? undefined } } : {}),
      ...(p.status === 'pending' ? { linkedSpecs: linkedSpecs.filter((l) => l.proposalId === p.id).map(({ id, title, version }) => ({ id, title, version })) } : {}),
      evidence: p.evidence,
      proposedBy: p.createdById ? name.get(p.createdById) : undefined, proposedByKind: (p.createdByKind as 'user' | 'agent' | null) ?? undefined,
      createdAt: p.createdAt.toISOString(),
      decidedBy: p.decidedById ? name.get(p.decidedById) : undefined, decidedByKind: (p.decidedByKind as 'user' | 'agent' | null) ?? undefined,
      decidedAt: p.decidedAt?.toISOString(), reason: p.reason ?? undefined, channel: p.channel ?? undefined,
    }
  })
}

/** [proposal id, asset id] pairs, for access checks. Unknown ids are left out. */
export async function assetsOfProposals(proposalIds: string[]): Promise<[string, string][]> {
  if (!proposalIds.length) return []
  return (await db.select({ id: recordProposals.id, assetId: recordProposals.assetId }).from(recordProposals)
    .where(inArray(recordProposals.id, proposalIds))).map((r) => [r.id, r.assetId])
}

export type CaptureItem = {
  id: string
  title: string
  description: string
  area?: string
  assetId?: string
  assetName?: string
  resolved: boolean
  /** Specs linked to it. With more than one, someone says which it delivered. */
  specs: { id: string; title: string; version: number }[]
  /** A pending proposal about just this item, to start from. */
  proposal?: Pick<RecordProposal, 'id' | 'kind' | 'title' | 'description' | 'area' | 'summary' | 'proposedBy' | 'proposedByKind'> & { capabilityId?: string; specId?: string; specVersion?: number }
  /** It is part of a pending proposal that covers several items; decide that on the Record tab. */
  groupedProposal?: boolean
}
export type CaptureCapability = { id: string; title: string; description: string; area?: string; revision: number }

/** What a dialog needs to ask "What changed in the record?" about some work items. */
export type RecordCapture = {
  /** Features and enhancements with no record decision yet, open ones included. */
  items: CaptureItem[]
  /** Current core features, by asset id. */
  capabilities: Record<string, CaptureCapability[]>
}

export async function getRecordCapture(workItemIds: string[]): Promise<RecordCapture> {
  if (!workItemIds.length) return { items: [], capabilities: {} }
  const rows = await db.select({ item: workItems, assetName: assets.name }).from(workItems).leftJoin(assets, eq(workItems.assetId, assets.id))
    .where(and(inArray(workItems.id, workItemIds), inArray(workItems.type, ['feature', 'enhancement'])))
  const decided = await decidedWorkItems(rows.map((r) => r.item.id))
  const open = rows.filter((r) => !decided.has(r.item.id) && r.item.status !== 'wont_do')
  const ids = open.map((r) => r.item.id)
  const assetIds = [...new Set(open.map((r) => r.item.assetId).filter((x): x is string => !!x))]
  if (!ids.length) return { items: [], capabilities: {} }

  const [linked, proposed, caps] = await Promise.all([
    db.select({ itemId: specLinks.targetId, id: specs.id, title: specs.title, version: specs.version }).from(specLinks)
      .innerJoin(specs, eq(specLinks.specId, specs.id)).where(and(eq(specLinks.targetType, 'work_item'), inArray(specLinks.targetId, ids))),
    listRecordProposals(assetIds, 'pending'),
    assetIds.length ? db.select().from(assetCapabilities).where(and(inArray(assetCapabilities.assetId, assetIds), eq(assetCapabilities.status, 'active'))) : [],
  ])
  const capabilities: RecordCapture['capabilities'] = Object.fromEntries(assetIds.map((id) => [id, []]))
  for (const c of caps) capabilities[c.assetId].push({ id: c.id, title: c.title, description: c.description, area: c.area ?? undefined, revision: c.revision })
  for (const list of Object.values(capabilities)) list.sort((a, b) => a.title.localeCompare(b.title))

  const items = open.map(({ item, assetName }): CaptureItem => {
    const p = proposed.find((x) => x.workItems.some((w) => w.id === item.id))
    return {
      id: item.id, title: item.title, description: item.description, area: item.area ?? undefined,
      assetId: item.assetId ?? undefined, assetName: assetName ?? undefined, resolved: item.status === 'resolved',
      specs: linked.filter((l) => l.itemId === item.id).map(({ id, title, version }) => ({ id, title, version })),
      ...(p && p.workItems.length === 1 ? { proposal: {
        id: p.id, kind: p.kind, title: p.title, description: p.description, area: p.area, summary: p.summary,
        proposedBy: p.proposedBy, proposedByKind: p.proposedByKind, capabilityId: p.capability?.id, specId: p.spec?.id, specVersion: p.spec?.version,
      } } : p ? { groupedProposal: true } : {}),
    }
  }).sort((a, b) => a.title.localeCompare(b.title))
  return { items, capabilities }
}

/** Every work item linked to the given plans. */
export async function linkedWorkItemIds(planIds: string[]) {
  if (!planIds.length) return []
  return (await db.selectDistinct({ id: workItemCodePlans.workItemId }).from(workItemCodePlans).where(inArray(workItemCodePlans.codePlanId, planIds))).map((r) => r.id)
}

/** Resolved features and enhancements on these plans that nobody has made a record decision about. */
export async function unrecordedWorkItems(planIds: string[]) {
  const ids = await linkedWorkItemIds(planIds)
  if (!ids.length) return []
  const rows = await db.select({ id: workItems.id, title: workItems.title, assetId: workItems.assetId }).from(workItems)
    .where(and(inArray(workItems.id, ids), eq(workItems.status, 'resolved'), inArray(workItems.type, ['feature', 'enhancement'])))
  const [decided, proposed] = await Promise.all([decidedWorkItems(ids), pendingProposalFor(ids)])
  return rows.filter((r) => !decided.has(r.id)).sort((a, b) => a.title.localeCompare(b.title))
    .map((r) => ({ id: r.id, title: r.title, assetId: r.assetId ?? undefined, ...(proposed.has(r.id) ? { pendingProposalId: proposed.get(r.id)! } : {}) }))
}
export type UnrecordedWorkItem = Awaited<ReturnType<typeof unrecordedWorkItems>>[number]
