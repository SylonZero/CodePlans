// Close-out: what happens to linked work items when the plan or release that
// delivered them is finished. Completing a plan or shipping a release never
// resolves work items on its own (an item can be linked to several plans, and
// plans often ship with follow-ups still open). Both report the linked items
// that are still open, and resolve the ones the caller asks for. Closing is
// also when the asset record is brought up to date: the caller can pass what
// the work changed, and the result lists what nobody has decided yet.
import { and, eq, inArray, ne } from 'drizzle-orm'
import { db } from './index'
import { codePlans, specLinks, specs, tasks, workItemCodePlans, workItems } from './schema'
import { updateCodePlan, updateRelease, updateWorkItemStatus } from './mutations'
import {
  getRecordCapture, linkedWorkItemIds, proposeRecordChanges, recordDecidedChanges, unrecordedWorkItems,
  type RecordCapture, type RecordChangeResult, type UnrecordedWorkItem,
} from './record-proposals'
import type { RecordChange } from '@/lib/record-changes'
import type { ArtifactActor } from './attribution'
import { OPEN_WORK_ITEM_STATUSES } from '@/lib/work-item-buckets'
import type { WorkItemSeverity, WorkItemStatus, WorkItemType } from '@/lib/types'

export type OpenLinkedWorkItem = {
  id: string
  title: string
  type: WorkItemType
  status: WorkItemStatus
  severity: WorkItemSeverity
  /** Mirrored from a connected tracker, which owns its status: it can't be resolved here. */
  mirrored: boolean
  /** Draft or active plans outside this plan or release that also link the item. */
  otherOpenPlans: { id: string; title: string; status: 'draft' | 'active' }[]
  /** The item's own tasks that aren't done. */
  unfinishedTaskCount: number
}

/**
 * Which linked open items to resolve. `true` resolves every one that is safe
 * to: not mirrored, not also linked to another draft or active plan, and with
 * no unfinished tasks. A list of ids resolves exactly those, including items
 * other plans still link and items with tasks left.
 */
export type ResolveSelection = true | string[]

export type SkippedWorkItem = {
  id: string
  title?: string
  reason: 'mirrored' | 'linked_to_other_open_plan' | 'unfinished_tasks' | 'not_linked_or_not_open'
}

export type CloseOutResult = {
  resolvedWorkItems: { id: string; title: string }[]
  skippedWorkItems: SkippedWorkItem[]
  /** Linked items still open after this call. */
  openLinkedWorkItems: OpenLinkedWorkItem[]
}

/** Open, planned or in-progress work items linked to any of the given plans. */
async function openItemsLinkedTo(planIds: string[]): Promise<OpenLinkedWorkItem[]> {
  if (planIds.length === 0) return []
  const rows = await db
    .select({
      id: workItems.id,
      title: workItems.title,
      type: workItems.type,
      status: workItems.status,
      severity: workItems.severity,
      source: workItems.source,
    })
    .from(workItems)
    .innerJoin(workItemCodePlans, eq(workItemCodePlans.workItemId, workItems.id))
    .where(and(
      inArray(workItemCodePlans.codePlanId, planIds),
      inArray(workItems.status, [...OPEN_WORK_ITEM_STATUSES]),
    ))

  const items = new Map<string, OpenLinkedWorkItem>()
  for (const { source, ...r } of rows) {
    if (!items.has(r.id)) items.set(r.id, { ...r, mirrored: source !== 'native', otherOpenPlans: [], unfinishedTaskCount: 0 })
  }
  if (items.size === 0) return []

  const inScope = new Set(planIds)
  const otherLinks = await db
    .select({
      workItemId: workItemCodePlans.workItemId,
      id: codePlans.id,
      title: codePlans.title,
      status: codePlans.status,
    })
    .from(workItemCodePlans)
    .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
    .where(and(
      inArray(workItemCodePlans.workItemId, [...items.keys()]),
      inArray(codePlans.status, ['draft', 'active']),
    ))
  for (const l of otherLinks) {
    if (inScope.has(l.id)) continue
    items.get(l.workItemId)!.otherOpenPlans.push({ id: l.id, title: l.title, status: l.status as 'draft' | 'active' })
  }

  const unfinished = await db.select({ workItemId: tasks.workItemId }).from(tasks)
    .where(and(inArray(tasks.workItemId, [...items.keys()]), ne(tasks.status, 'done')))
  for (const t of unfinished) items.get(t.workItemId!)!.unfinishedTaskCount += 1

  return [...items.values()].sort((a, b) => a.title.localeCompare(b.title))
}

async function releasePlanIds(releaseId: string) {
  const rows = await db.select({ id: codePlans.id }).from(codePlans).where(eq(codePlans.releaseId, releaseId))
  return rows.map((r) => r.id)
}

/** Linked work items a plan would leave open if it were completed now. */
export function getOpenWorkItemsForPlan(planId: string) {
  return openItemsLinkedTo([planId])
}

/** Work items, across a release's attached plans, that shipping it would leave open. */
export async function getOpenWorkItemsForRelease(releaseId: string) {
  return openItemsLinkedTo(await releasePlanIds(releaseId))
}

async function closeOut(planIds: string[], selection: ResolveSelection | undefined, actor?: ArtifactActor): Promise<CloseOutResult> {
  const candidates = await openItemsLinkedTo(planIds)
  const resolvedWorkItems: CloseOutResult['resolvedWorkItems'] = []
  const skippedWorkItems: SkippedWorkItem[] = []
  if (selection === undefined) return { resolvedWorkItems, skippedWorkItems, openLinkedWorkItems: candidates }

  const chosen = selection === true ? null : new Set(selection)
  if (chosen) {
    const linked = new Set(candidates.map((c) => c.id))
    for (const id of chosen) {
      if (!linked.has(id)) skippedWorkItems.push({ id, reason: 'not_linked_or_not_open' })
    }
  }

  const resolved = new Set<string>()
  for (const c of candidates) {
    if (chosen && !chosen.has(c.id)) continue
    if (c.mirrored) {
      skippedWorkItems.push({ id: c.id, title: c.title, reason: 'mirrored' })
      continue
    }
    // "All" stays conservative; naming the item is how a caller overrides this.
    if (!chosen && c.otherOpenPlans.length > 0) {
      skippedWorkItems.push({ id: c.id, title: c.title, reason: 'linked_to_other_open_plan' })
      continue
    }
    if (!chosen && c.unfinishedTaskCount > 0) {
      skippedWorkItems.push({ id: c.id, title: c.title, reason: 'unfinished_tasks' })
      continue
    }
    const item = await updateWorkItemStatus(c.id, 'resolved', actor)
    if (item) {
      resolved.add(c.id)
      resolvedWorkItems.push({ id: c.id, title: c.title })
    }
  }

  return {
    resolvedWorkItems,
    skippedWorkItems,
    openLinkedWorkItems: candidates.filter((c) => !resolved.has(c.id)),
  }
}

export type CloseOutOptions = {
  resolveLinkedWorkItems?: ResolveSelection
  /** What the work changed in the asset record. */
  recordChanges?: RecordChange[]
  /** True only when a person has decided on recordChanges; otherwise they are filed as pending proposals. */
  acceptRecordChanges?: boolean
  /** How the person's decision reached us, e.g. chat. */
  channel?: string
}

export type RecordCloseOut = {
  /** One result per submitted record change, in order. */
  recordChanges?: RecordChangeResult[]
  /** Resolved features and enhancements with no record decision yet. */
  unrecordedWorkItems: UnrecordedWorkItem[]
}

/** After the items are resolved, so accepting their record changes is allowed. */
async function closeRecord(planIds: string[], productId: string, opts: CloseOutOptions, actor?: ArtifactActor, codePlanId?: string): Promise<RecordCloseOut> {
  const write = opts.acceptRecordChanges ? recordDecidedChanges : proposeRecordChanges
  const recordChanges = opts.recordChanges?.length && actor
    ? await write({ productId }, opts.recordChanges, actor, { codePlanId, channel: opts.channel })
    : undefined
  return { ...(recordChanges ? { recordChanges } : {}), unrecordedWorkItems: await unrecordedWorkItems(planIds) }
}

/** Mark a plan completed, optionally resolving the linked work items it delivered and recording what they changed. */
export async function completePlan(id: string, opts: CloseOutOptions = {}, actor?: ArtifactActor) {
  const plan = await updateCodePlan(id, { status: 'completed' }, actor)
  if (!plan) return null
  const items = await closeOut([id], opts.resolveLinkedWorkItems, actor)
  return { plan, ...items, ...(await closeRecord([id], plan.productId, opts, actor, id)) }
}

/** Mark a release shipped, optionally resolving the work items its plans delivered and recording what they changed. */
export async function shipRelease(id: string, opts: CloseOutOptions = {}, actor?: ArtifactActor) {
  const release = await updateRelease(id, { status: 'shipped' }, actor)
  if (!release) return null
  const planIds = await releasePlanIds(id)
  const items = await closeOut(planIds, opts.resolveLinkedWorkItems, actor)
  return { release, ...items, ...(await closeRecord(planIds, release.productId, opts, actor)) }
}

export type UnfinishedSpec = { id: string; title: string; status: 'draft' | 'in_review' }
export type CloseOutRecord = RecordCapture & {
  /** Specs the plans create or revise that nobody has made active. Closing doesn't change them. */
  unfinishedSpecs: UnfinishedSpec[]
}

async function closeOutRecord(planIds: string[]): Promise<CloseOutRecord> {
  const [capture, unfinished] = await Promise.all([
    linkedWorkItemIds(planIds).then(getRecordCapture),
    planIds.length ? db.selectDistinct({ id: specs.id, title: specs.title, status: specs.status }).from(specLinks)
      .innerJoin(specs, eq(specLinks.specId, specs.id))
      .where(and(eq(specLinks.targetType, 'code_plan'), inArray(specLinks.targetId, planIds),
        inArray(specLinks.relationshipType, ['creates', 'revises']), inArray(specs.status, ['draft', 'in_review']))) : [],
  ])
  return { ...capture, unfinishedSpecs: (unfinished as UnfinishedSpec[]).sort((a, b) => a.title.localeCompare(b.title)) }
}

/** What the Mark Complete dialog asks about the record. */
export function getCloseOutRecordForPlan(planId: string) {
  return closeOutRecord([planId])
}

/** What the Mark Shipped dialog asks about the record. */
export async function getCloseOutRecordForRelease(releaseId: string) {
  return closeOutRecord(await releasePlanIds(releaseId))
}
