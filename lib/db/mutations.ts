import { createdBy, editedBy, type ArtifactActor } from './attribution'
import { db } from './index'
import { requireSpec, reviseSpec, specAssetAnchors, refreshSpecAssetLinks, auditSpec } from './specs'
import { logAudit } from './audit'
import { bumpPlanRevision, decisionIsCurrent, lastApprovedVersion, onSubjectRevised, subjectVersion } from './review-state'
import { assertActivationAllowed, assertTaskCanStart } from './workflow'
import { receiptText, refreshReceipts } from './capability-deliveries'
import { ownedBy, taskOwner, type TaskOwner } from './plan-tasks'
import { placeTask, renumber, sortTasks } from '@/lib/task-order'
import { ForbiddenError, canEditProduct, productIdFor } from './authz'
import { externalRefColumns, IntakeError, type ExternalRef } from './intake'
import { assertIntegrationScopeCanChange, integrationScopeChanged, IntegrationScopeChangeError, jiraSyncSnapshot, type IntegrationRow } from './integration-scope'
import type { IntegrationConfig } from '@/lib/integrations/types'
import { designNotePatternInput, type DesignNotePattern } from '@/lib/review-metadata'
import {
  products,
  assets,
  assetOwners,
  assetDependencies,
  integrations,
  codePlans,
  codePlanAssets,
  workItems,
  workItemCodePlans,
  tasks,
  releases,
  releaseAssets,
  assetDesignLog,
  assetCapabilities,
  assetCapabilityDeliveries,
  specs,
  specLinks,
} from './schema'
import { eq, and, ne, inArray, or } from 'drizzle-orm'
import type { WorkItemType, WorkItemStatus, WorkItemSeverity, ReleaseStatus } from '@/lib/types'

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export { logAudit } from './audit'

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

type CreateProductData = {
  name: string
  slug: string
  description: string
  tags: string[]
  organizationId?: string
}

export async function createProduct(data: CreateProductData, userId: string) {
  const [product] = await db
    .insert(products)
    .values({
      ...data,
      ...createdBy({ id: userId }),
      creatorId: userId,
    })
    .returning()
  await logAudit({ entityType: 'product', entityId: product.id, event: 'created', actor: { id: userId }, payload: { name: product.name } })
  return product
}

type UpdateProductData = Partial<Pick<CreateProductData, 'name' | 'description' | 'tags'>>

/** Returns null when the product is missing or the user may not edit it (see canEditProduct). */
export async function updateProduct(id: string, data: UpdateProductData, userId: string) {
  if (!(await canEditProduct(userId, id))) return null
  const [product] = await db
    .update(products)
    .set({ ...data, ...editedBy({ id: userId }), updatedAt: new Date() })
    .where(eq(products.id, id))
    .returning()
  if (product) await logAudit({ entityType: 'product', entityId: product.id, event: 'updated', actor: { id: userId }, payload: { name: product.name } })
  return product ?? null
}

/**
 * Hard delete. Not called by the normal UI/MCP path — archiveProduct is the
 * user-facing "delete" action (spec "Deletion & Cascade Design for Core
 * Entities", Phase 4). Kept for a possible future admin-only purge.
 */
export async function deleteProduct(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(products)
    .where(eq(products.id, id))
    .returning({ id: products.id, name: products.name, organizationId: products.organizationId })
  if (deleted) await logAudit({ entityType: 'product', entityId: deleted.id, event: 'deleted', actor, payload: { name: deleted.name }, productId: deleted.id, organizationId: deleted.organizationId })
  return deleted ?? null
}

/**
 * Soft-delete tombstone — the product row (and everything beneath it: assets,
 * plans, releases, work items, specs) is kept, just made unreachable through
 * productAccessWhere's default (see lib/db/queries.ts). Nothing on those child
 * rows is touched or flagged — they simply stop resolving through the one
 * shared access check. Idempotent: archiving an already-archived product just
 * updates who/when.
 */
export async function archiveProduct(id: string, actor?: ArtifactActor) {
  const [archived] = await db
    .update(products)
    .set({
      archivedAt: new Date(),
      archivedById: actor?.id ?? null,
      archivedByKind: actor ? (actor.kind ?? 'user') : null,
      updatedAt: new Date(),
    })
    .where(eq(products.id, id))
    .returning()
  if (archived) await logAudit({ entityType: 'product', entityId: archived.id, event: 'archived', actor, payload: { name: archived.name } })
  return archived ?? null
}

export async function restoreProduct(id: string, actor?: ArtifactActor) {
  const [restored] = await db
    .update(products)
    .set({ archivedAt: null, archivedById: null, archivedByKind: null, updatedAt: new Date() })
    .where(eq(products.id, id))
    .returning()
  if (restored) await logAudit({ entityType: 'product', entityId: restored.id, event: 'restored', actor, payload: { name: restored.name } })
  return restored ?? null
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

type CreateAssetData = {
  productId: string
  name: string
  type: 'app' | 'service' | 'library' | 'datastore' | 'platform'
  description: string
  tags: string[]
  repositoryUrl?: string
  repoPath?: string
  documentationUrl?: string
  /** Free text; conventional taxonomy in layers-and-boundaries-spec §3. */
  layer?: string
}

export async function createAsset(data: CreateAssetData, actor?: ArtifactActor) {
  // Idempotent by (product, name) so agent re-runs can't duplicate assets.
  const existing = await db.query.assets.findFirst({
    where: and(eq(assets.productId, data.productId), eq(assets.name, data.name)),
  })
  if (existing) return existing
  const [asset] = await db.insert(assets).values({ ...data, ...createdBy(actor) }).returning()
  await logAudit({ entityType: 'asset', entityId: asset.id, event: 'created', actor, payload: { name: asset.name } })
  return asset
}

type UpdateAssetData = Partial<Omit<CreateAssetData, 'productId' | 'layer'> & {
  health: 'healthy' | 'warning' | 'critical'
  status: 'active' | 'deprecated' | 'planned'
  techDebtScore: number
  notes: string
  /** null clears the explicit layer (the type default takes over). */
  layer: string | null
}>

export async function updateAsset(id: string, data: UpdateAssetData, actor?: ArtifactActor) {
  const [asset] = await db
    .update(assets)
    .set({ ...data, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(assets.id, id))
    .returning()
  if (asset) await logAudit({ entityType: 'asset', entityId: asset.id, event: 'updated', actor, payload: { name: asset.name } })
  return asset ?? null
}

/**
 * Hard delete. Not called by the normal UI/MCP path — archiveAsset is the
 * user-facing "delete" action (spec "Deletion & Cascade Design for Core
 * Entities", Phase 3). Kept for a possible future admin-only purge of
 * genuinely empty/orphaned assets.
 */
export async function deleteAsset(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(assets)
    .where(eq(assets.id, id))
    .returning({ id: assets.id, name: assets.name, productId: assets.productId })
  if (deleted) {
    await db.delete(specLinks).where(and(eq(specLinks.targetType, 'asset'), eq(specLinks.targetId, id)))
    await logAudit({ entityType: 'asset', entityId: deleted.id, event: 'deleted', actor, payload: { name: deleted.name }, productId: deleted.productId })
  }
  return deleted ?? null
}

/**
 * Soft-delete tombstone — the asset row is kept, just hidden from default
 * views (see the isNull(assets.archivedAt) filters in lib/db/queries.ts).
 * Idempotent: archiving an already-archived asset just updates who/when.
 */
export async function archiveAsset(id: string, reason?: string, actor?: ArtifactActor) {
  const existing = await db.query.assets.findFirst({ where: eq(assets.id, id) })
  if (!existing) return null
  const [archived] = await db
    .update(assets)
    .set({
      archivedAt: new Date(),
      archivedById: actor?.id ?? null,
      archivedByKind: actor ? (actor.kind ?? 'user') : null,
      updatedAt: new Date(),
      ...(reason ? { notes: `${existing.notes ? existing.notes + '\n\n' : ''}**Archived:** ${reason}` } : {}),
    })
    .where(eq(assets.id, id))
    .returning()
  if (archived) await logAudit({ entityType: 'asset', entityId: archived.id, event: 'archived', actor, payload: { name: archived.name } })
  return archived ?? null
}

export async function restoreAsset(id: string, actor?: ArtifactActor) {
  const [restored] = await db
    .update(assets)
    .set({ archivedAt: null, archivedById: null, archivedByKind: null, updatedAt: new Date() })
    .where(eq(assets.id, id))
    .returning()
  if (restored) await logAudit({ entityType: 'asset', entityId: restored.id, event: 'restored', actor, payload: { name: restored.name } })
  return restored ?? null
}

export const CODE_OWNERS_FORBIDDEN = "Only an org owner/admin or this product's engineering manager can change code owners."

/**
 * Replace the full owner set for an asset. Code owners decide who must review
 * changes to it, so changing them takes the same standing as assigning other
 * responsibilities (an org owner/admin or the product's engineering manager),
 * except naming the first owners of an asset you created. Each owner added or
 * removed is recorded, and people added are told. Without an actor (seeding,
 * system jobs) no check applies.
 */
export async function setAssetOwners(assetId: string, userIds: string[], actor?: ArtifactActor) {
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) })
  if (!asset) return
  const before = (await db.select({ userId: assetOwners.userId }).from(assetOwners).where(eq(assetOwners.assetId, assetId))).map((r) => r.userId)
  const unique = [...new Set(userIds)]
  const added = unique.filter((id) => !before.includes(id))
  const removed = before.filter((id) => !unique.includes(id))
  if (!added.length && !removed.length) return
  if (actor) {
    const { canManageResponsibilities } = await import('./responsibilities')
    const firstOwnersOfOwnAsset = before.length === 0 && asset.createdById === actor.id
    if (!firstOwnersOfOwnAsset && !(await canManageResponsibilities(actor.id, asset.productId))) throw new ForbiddenError(CODE_OWNERS_FORBIDDEN)
  }
  await db.delete(assetOwners).where(eq(assetOwners.assetId, assetId))
  if (unique.length > 0) {
    await db.insert(assetOwners).values(unique.map((userId) => ({ assetId, userId, ...createdBy(actor) })))
  }
  for (const userId of added) await logAudit({ entityType: 'asset', entityId: assetId, event: 'owner_added', actor, productId: asset.productId, payload: { userId, name: asset.name } })
  for (const userId of removed) await logAudit({ entityType: 'asset', entityId: assetId, event: 'owner_removed', actor, productId: asset.productId, payload: { userId, name: asset.name } })
}

/**
 * Move an asset to another product (layers-and-boundaries-spec §5).
 * Blocked while draft/active plans target the asset (a silent move would
 * falsify them — retarget or complete first). Work items follow the asset;
 * history (release stamps, completed-plan links, capabilities, design log)
 * is deliberately left untouched. Access is validated at the caller layer.
 */
export async function moveAsset(assetId: string, targetProductId: string, actor?: ArtifactActor) {
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) })
  if (!asset) return { error: 'Asset not found' as const }
  if (asset.productId === targetProductId) return { asset, moved: false as const }
  const target = await db.query.products.findFirst({ where: eq(products.id, targetProductId) })
  if (!target) return { error: 'Target product not found' as const }

  const blockingPlans = await db
    .select({ id: codePlans.id, title: codePlans.title, status: codePlans.status })
    .from(codePlanAssets)
    .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
    .where(and(eq(codePlanAssets.assetId, assetId), inArray(codePlans.status, ['draft', 'active'])))
  if (blockingPlans.length > 0) {
    return {
      error: 'Blocked by open plans targeting this asset — retarget or complete them, then retry' as const,
      blockingPlans,
    }
  }

  const itemIds = (await db.select({ id: workItems.id }).from(workItems).where(eq(workItems.assetId, assetId))).map((r) => r.id)
  const linkedSpecs = await db.select({ id: specLinks.id }).from(specLinks).where(or(
    and(eq(specLinks.targetType, 'asset'), eq(specLinks.targetId, assetId)),
    itemIds.length ? and(eq(specLinks.targetType, 'work_item'), inArray(specLinks.targetId, itemIds)) : undefined,
  ))
  if (linkedSpecs.length) return { error: 'Unlink specs from this asset and its work items before moving products' as const }

  const [moved] = await db
    .update(assets)
    .set({ productId: targetProductId, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(assets.id, assetId))
    .returning()
  await db.update(workItems).set({ productId: targetProductId, ...editedBy(actor), updatedAt: new Date() }).where(eq(workItems.assetId, assetId))
  await logAudit({ entityType: 'asset', entityId: assetId, event: 'moved', actor, payload: { name: asset.name, fromProductId: asset.productId, toProductId: targetProductId } })
  return { asset: moved, moved: true as const }
}

// ---------------------------------------------------------------------------
// Code Plans
// ---------------------------------------------------------------------------

type CreateCodePlanData = {
  title: string
  description: string
  productId: string
  type: 'refactor' | 'feature' | 'improvement' | 'bugfix'
  tags: string[]
  targetAssetIds: string[]
  startDate?: string
  endDate?: string
  deadline?: string
  ownerId?: string | null
}

// codePlanAssets is the source of truth for plan↔asset links (the deprecated
// array column was dropped in v0.3.0). Plan assignees aren't a stored link at
// all — see getCodePlan/getCodePlans, which derive them from task.assigneeId.

/** Returns true when the plan's targets changed. */
async function syncPlanAssets(planId: string, assetIds: string[], actor?: ArtifactActor) {
  let changed = false
  const existing = await db
    .select({ assetId: codePlanAssets.assetId })
    .from(codePlanAssets)
    .where(eq(codePlanAssets.codePlanId, planId))
  const keep = new Set(assetIds)
  const current = new Set(existing.map((r) => r.assetId))

  for (const r of existing) {
    if (!keep.has(r.assetId)) {
      await db
        .delete(codePlanAssets)
        .where(and(eq(codePlanAssets.codePlanId, planId), eq(codePlanAssets.assetId, r.assetId)))
      await logAudit({ entityType: 'code_plan', entityId: planId, event: 'asset_removed', actor, payload: { assetId: r.assetId } })
      changed = true
    }
  }
  const toAdd = assetIds.filter((id) => !current.has(id))
  if (toAdd.length > 0) {
    await db.insert(codePlanAssets).values(toAdd.map((assetId) => ({ codePlanId: planId, assetId })))
    for (const assetId of toAdd) await logAudit({ entityType: 'code_plan', entityId: planId, event: 'asset_added', actor, payload: { assetId } })
    changed = true
  }
  return changed
}

export async function createCodePlan(data: CreateCodePlanData, userId: string, actorKind: 'user' | 'agent' = 'user') {
  const { targetAssetIds, ...columns } = data
  const actor = { id: userId, kind: actorKind }
  const [plan] = await db
    .insert(codePlans)
    .values({
      ...columns,
      ...createdBy(actor), creatorId: userId,
      status: 'draft',
    })
    .returning()
  await syncPlanAssets(plan.id, targetAssetIds, actor)
  await logAudit({ entityType: 'code_plan', entityId: plan.id, event: 'created', actor, payload: { title: plan.title } })
  return plan
}

type UpdateCodePlanData = Partial<
  Omit<CreateCodePlanData, 'productId'> & {
    status: 'draft' | 'active' | 'completed' | 'cancelled'
  }
>

export async function updateCodePlan(id: string, data: UpdateCodePlanData, actor?: ArtifactActor) {
  const { targetAssetIds, ...columns } = data
  const before = await db.query.codePlans.findFirst({ where: eq(codePlans.id, id) })
  if (before && actor && data.status === 'active' && before.status !== 'active') {
    // Scope edits in the same change start a new revision, which no approval covers yet.
    const changesContent = (columns.description !== undefined && columns.description !== before.description)
      || (targetAssetIds !== undefined && !(await sameTargets(id, targetAssetIds)))
    await assertActivationAllowed({ subjectType: 'code_plan', subjectId: id, transition: 'activate', actor, changesContent })
  }
  const [plan] = await db
    .update(codePlans)
    .set({ ...columns, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(codePlans.id, id))
    .returning()
  if (!plan) return null
  let scopeChanged = columns.description !== undefined && before?.description !== plan.description
  if (targetAssetIds !== undefined) {
    scopeChanged = (await syncPlanAssets(id, targetAssetIds, actor)) || scopeChanged
    await refreshSpecAssetLinks('code_plan', id)
  }
  if (scopeChanged) await bumpPlanRevision(id, actor?.id)
  const event =
    data.status === 'active' ? 'activated'
    : data.status === 'completed' ? 'completed'
    : data.status === 'cancelled' ? 'cancelled'
    : 'updated'
  await logAudit({ entityType: 'code_plan', entityId: plan.id, event, actor, payload: { title: plan.title } })
  return plan
}

async function sameTargets(planId: string, assetIds: string[]) {
  const current = new Set((await db.select({ id: codePlanAssets.assetId }).from(codePlanAssets).where(eq(codePlanAssets.codePlanId, planId))).map((r) => r.id))
  const next = new Set(assetIds)
  return current.size === next.size && [...next].every((id) => current.has(id))
}

/**
 * Authorization (creator or org owner/admin — see lib/db/authz.ts
 * canDeleteCodePlan) must be checked by the caller before calling this; it
 * used to filter by creatorId here, which blocked the owner/admin override
 * the unified delete-authorization rule now requires.
 */
export async function deleteCodePlan(id: string, actorId: string) {
  const [deleted] = await db
    .delete(codePlans)
    .where(eq(codePlans.id, id))
    .returning({ id: codePlans.id, title: codePlans.title, productId: codePlans.productId })
  if (deleted) {
    await db.delete(specLinks).where(and(eq(specLinks.targetType, 'code_plan'), eq(specLinks.targetId, id)))
    await logAudit({ entityType: 'code_plan', entityId: deleted.id, event: 'deleted', actor: { id: actorId }, payload: { title: deleted.title }, productId: deleted.productId })
  }
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

type CreateTaskData = {
  /** The owner: exactly one of codePlanId and workItemId. */
  codePlanId?: string
  workItemId?: string
  assetId?: string
  title: string
  description: string
  priority: 'low' | 'medium' | 'high' | 'critical'
  tags: string[]
  assigneeId?: string
  startDate?: string
  endDate?: string
  estimatedEffort?: number
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** An owner's tasks in display order. */
async function taskGroup(tx: Tx, owner: TaskOwner) {
  return sortTasks(await tx
    .select({ id: tasks.id, title: tasks.title, createdAt: tasks.createdAt, position: tasks.position })
    .from(tasks).where(ownedBy(owner)))
}

// Reordering leaves updatedAt alone: velocity counts a done task in the week
// it was last updated.
async function storePositions(tx: Tx, positions: { id: string; position: number }[]) {
  for (const { id, position } of positions) await tx.update(tasks).set({ position }).where(eq(tasks.id, id))
}

/** Makes room in the owner's list and returns the position to store. `after`: a task id, null for first, undefined for last. */
async function takePlace(tx: Tx, owner: TaskOwner, after: string | null | undefined, taskId?: string) {
  const { position, renumbered } = placeTask((await taskGroup(tx, owner)).filter((t) => t.id !== taskId), after)
  await storePositions(tx, renumbered)
  return position
}

/** Adds a task to the end of its owner's list, or after `afterTaskId` (null: first). */
export async function createTask({ afterTaskId, ...data }: CreateTaskData & { afterTaskId?: string | null }, actor?: ArtifactActor) {
  const owner = taskOwner(data)
  const { task, created } = await db.transaction(async (tx) => {
    // Idempotent by (owner, title) so agent re-runs can't duplicate tasks.
    const existing = await tx.query.tasks.findFirst({ where: and(ownedBy(owner), eq(tasks.title, data.title)) })
    if (existing) return { task: existing, created: false }
    const position = await takePlace(tx, owner, afterTaskId)
    const [task] = await tx.insert(tasks).values({ ...data, position, ...createdBy(actor) }).returning()
    return { task, created: true }
  })
  if (!created) return task
  await logAudit({ entityType: 'task', entityId: task.id, event: 'created', actor, payload: { title: task.title } })
  if (task.assigneeId) await logAudit({ entityType: 'task', entityId: task.id, event: 'assigned', actor, payload: { title: task.title, assigneeId: task.assigneeId } })
  return task
}

type UpdateTaskData = Partial<Omit<CreateTaskData, 'codePlanId' | 'workItemId' | 'assigneeId'> & {
  status: 'not_started' | 'in_progress' | 'done'
  actualEffort: number
  percentComplete: number
  assigneeId: string | null
}>

export async function updateTask(id: string, data: UpdateTaskData, actor?: ArtifactActor) {
  const existing = await db.query.tasks.findFirst({ where: eq(tasks.id, id) })
  if (!existing) return null

  // Mirrored tasks: the external tracker owns title/description/status/tags.
  // Assignee, effort, priority, and asset scope remain locally editable.
  const patch: UpdateTaskData =
    existing.source !== 'native'
      ? {
          assetId: data.assetId,
          assigneeId: data.assigneeId,
          priority: data.priority,
          estimatedEffort: data.estimatedEffort,
          actualEffort: data.actualEffort,
        }
      : data
  if (actor && patch.status && patch.status !== 'not_started' && existing.status === 'not_started') {
    await assertTaskCanStart(existing, actor)
  }

  const [task] = await db
    .update(tasks)
    .set({ ...patch, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(tasks.id, id))
    .returning()
  if (task) await logAudit({ entityType: 'task', entityId: task.id, event: 'updated', actor, payload: { title: task.title } })
  if (task?.assigneeId && task.assigneeId !== existing.assigneeId) {
    await logAudit({ entityType: 'task', entityId: task.id, event: 'assigned', actor, payload: { title: task.title, assigneeId: task.assigneeId } })
  }
  if (task && existing.status === 'not_started' && task.status !== 'not_started') await workItemStarted(task.workItemId, actor)
  return task ?? null
}

/**
 * Work on one of an item's tasks is work on the item: an open or planned one
 * moves to in progress. Finishing its tasks doesn't resolve it, since only a
 * person or agent looking at the item knows whether they covered it.
 */
async function workItemStarted(workItemId: string | null, actor?: ArtifactActor) {
  if (!workItemId) return
  const item = await db.query.workItems.findFirst({ where: eq(workItems.id, workItemId) })
  if (item && (item.status === 'open' || item.status === 'planned')) await updateWorkItemStatus(workItemId, 'in_progress', actor)
}

export async function updateTaskStatus(id: string, status: 'not_started' | 'in_progress' | 'done', actor?: ArtifactActor) {
  const existing = await db.query.tasks.findFirst({ where: eq(tasks.id, id) })
  if (!existing) return null
  // Status is mirrored — close/reopen the issue in the external tracker instead.
  if (existing.source !== 'native') return null
  // Starting work is an activation: an extension may require the plan to be approved first.
  if (actor && status !== 'not_started' && existing.status === 'not_started') {
    await assertTaskCanStart(existing, actor)
  }

  const [task] = await db
    .update(tasks)
    .set({ status, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(tasks.id, id))
    .returning()
  if (task) {
    await logAudit({
      entityType: 'task',
      entityId: task.id,
      event: status === 'done' ? 'completed' : 'status_changed',
      actor,
      payload: { title: task.title, status },
    })
    if (existing.status === 'not_started' && status !== 'not_started') await workItemStarted(task.workItemId, actor)
  }
  return task ?? null
}

/**
 * Give a task another owner: a plan (e.g. deferred to a later iteration) or a
 * work item (it turns out to be a step of building that item). It goes to the
 * end of the new list.
 */
export async function moveTask(id: string, owner: TaskOwner, actor?: ArtifactActor) {
  const existing = await db.query.tasks.findFirst({ where: eq(tasks.id, id) })
  if (!existing) return null
  const target = { codePlanId: null, workItemId: null, ...owner }
  if (existing.codePlanId === target.codePlanId && existing.workItemId === target.workItemId) return existing
  if (target.workItemId && existing.source !== 'native') {
    throw new Error('A task mirrored from a tracker stays on its code plan.')
  }
  // Started work moving to another owner counts as starting it there.
  if (actor && existing.status !== 'not_started') await assertTaskCanStart({ id, ...target }, actor)
  const task = await db.transaction(async (tx) => {
    const position = await takePlace(tx, owner, undefined, id)
    const [moved] = await tx
      .update(tasks)
      .set({ ...target, position, ...editedBy(actor), updatedAt: new Date() })
      .where(eq(tasks.id, id))
      .returning()
    return moved
  })
  if (task) await logAudit({ entityType: 'task', entityId: task.id, event: 'moved', actor, payload: { title: task.title, ...owner } })
  if (task && task.status !== 'not_started') await workItemStarted(task.workItemId, actor)
  return task ?? null
}

/** Move a task within its owner's list: after another task there, or first (null). */
export async function moveTaskAfter(id: string, afterTaskId: string | null, actor?: ArtifactActor) {
  const task = await db.transaction(async (tx) => {
    const existing = await tx.query.tasks.findFirst({ where: eq(tasks.id, id) })
    if (!existing || afterTaskId === id) return existing
    const position = await takePlace(tx, taskOwner(existing), afterTaskId, id)
    const [moved] = await tx.update(tasks).set({ position }).where(eq(tasks.id, id)).returning()
    return moved
  })
  if (task) await logAudit({ entityType: 'task', entityId: task.id, event: 'reordered', actor, payload: { title: task.title, afterTaskId } })
  return task ?? null
}

/**
 * Set the order of an owner's own tasks. Tasks left out of `taskIds` keep their
 * current order after the listed ones. Returns the ids in their new order.
 */
export async function reorderTasks(owner: TaskOwner, taskIds: string[], actor?: ArtifactActor): Promise<string[]> {
  if (new Set(taskIds).size !== taskIds.length) throw new Error('A task is listed more than once.')
  const order = await db.transaction(async (tx) => {
    const group = await taskGroup(tx, owner)
    const byId = new Map(group.map((t) => [t.id, t]))
    const unknown = taskIds.filter((id) => !byId.has(id))
    if (unknown.length) {
      throw new Error(`Not tasks of this ${'workItemId' in owner ? 'work item' : 'code plan'} itself: ${unknown.join(', ')}`)
    }
    const listed = new Set(taskIds)
    const next = [...taskIds.map((id) => byId.get(id)!), ...group.filter((t) => !listed.has(t.id))]
    await storePositions(tx, renumber(next))
    return next.map((t) => t.id)
  })
  await logAudit({
    entityType: 'workItemId' in owner ? 'work_item' : 'code_plan', entityId: 'workItemId' in owner ? owner.workItemId : owner.codePlanId,
    event: 'tasks_reordered', actor, payload: { taskCount: order.length },
  })
  return order
}

type PlannedTask = Omit<CreateTaskData, 'codePlanId' | 'workItemId'>

/**
 * Break a work item into tasks, in the order given. A title the item already
 * has keeps its task, and new ones go right after the task listed before them,
 * so re-running with a longer list fills in the gaps without duplicates.
 */
export async function planWorkItem(workItemId: string, planned: PlannedTask[], actor?: ArtifactActor) {
  let previous: string | undefined
  for (const task of planned) {
    previous = (await createTask({ ...task, workItemId, afterTaskId: previous }, actor)).id
  }
}

export async function deleteTask(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(tasks)
    .where(eq(tasks.id, id))
    .returning({ id: tasks.id, title: tasks.title, codePlanId: tasks.codePlanId, workItemId: tasks.workItemId })
  if (deleted) {
    const owner = taskOwner(deleted)
    await logAudit({ entityType: 'task', entityId: deleted.id, event: 'deleted', actor, payload: { title: deleted.title, ...owner }, productId: await productIdFor(owner) })
  }
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Plan ↔ external scope linking (tier 2/3 task sync)
// ---------------------------------------------------------------------------

type LinkPlanScopeData = {
  provider: string
  connectionId: string
  externalId: string
  externalKey?: string
  externalUrl?: string
}

export async function linkPlanToExternalScope(planId: string, data: LinkPlanScopeData, actor?: ArtifactActor) {
  const [plan] = await db
    .update(codePlans)
    .set({
      source: data.provider as typeof codePlans.$inferSelect.source,
      connectionId: data.connectionId,
      externalId: data.externalId,
      externalKey: data.externalKey ?? null,
      externalUrl: data.externalUrl ?? null,
      ...editedBy(actor), updatedAt: new Date(),
    })
    .where(eq(codePlans.id, planId))
    .returning()
  if (plan) await logAudit({ entityType: 'code_plan', entityId: plan.id, event: 'linked_external_scope', actor, payload: { scopeTitle: data.externalKey } })
  return plan ?? null
}

/**
 * Detach a plan from its external scope. Already-mirrored tasks are converted
 * to native so they stay editable and are no longer touched by sync.
 */
export async function unlinkPlanFromExternalScope(planId: string, actor?: ArtifactActor) {
  await db
    .update(tasks)
    .set({ source: 'native', connectionId: null, externalId: null, updatedAt: new Date() })
    .where(and(eq(tasks.codePlanId, planId), ne(tasks.source, 'native')))
  const [plan] = await db
    .update(codePlans)
    .set({
      source: 'native',
      connectionId: null,
      externalId: null,
      externalKey: null,
      externalUrl: null,
      ...editedBy(actor), updatedAt: new Date(),
    })
    .where(eq(codePlans.id, planId))
    .returning()
  if (plan) await logAudit({ entityType: 'code_plan', entityId: plan.id, event: 'unlinked_external_scope', actor })
  return plan ?? null
}

// ---------------------------------------------------------------------------
// Work Items
// ---------------------------------------------------------------------------

type CreateWorkItemData = {
  productId: string
  assetId?: string
  area?: string
  type: WorkItemType
  title: string
  description: string
  severity: WorkItemSeverity
  ownerId?: string | null
  tags: string[]
  /** Where an outside report lives; makes the item external and untriaged (lib/db/intake.ts). */
  external?: ExternalRef
}

export async function createWorkItem(data: CreateWorkItemData, userId: string, actorKind: 'user' | 'agent' = 'user') {
  const actor = { id: userId, kind: actorKind }
  const { external, ...fields } = data
  const ref = external ? await externalRefColumns(data.productId, external) : {}
  const [item] = await db
    .insert(workItems)
    .values({ ...fields, ...ref, ...createdBy(actor), reporterId: userId })
    .returning()
  await logAudit({ entityType: 'work_item', entityId: item.id, event: 'created', actor, payload: { title: item.title, type: item.type } })
  if (item.ownerId) await logAudit({ entityType: 'work_item', entityId: item.id, event: 'assigned', actor, payload: { title: item.title, ownerId: item.ownerId } })
  return item
}

type UpdateWorkItemData = Partial<
  Omit<CreateWorkItemData, 'productId' | 'assetId' | 'area' | 'external'> & {
    status: WorkItemStatus
    assetId: string | null
    area: string | null
    /** Attach or replace the external reference; null removes it and the triage decision. */
    external: ExternalRef | null
  }
>

export async function updateWorkItem(id: string, data: UpdateWorkItemData, actor?: ArtifactActor) {
  const existing = await db.query.workItems.findFirst({ where: eq(workItems.id, id) })
  if (!existing) return null

  // Mirrored items: the external tracker owns title/description/status/type/tags.
  // Only the native annotation fields may be edited locally.
  const { external, ...rest } = data
  const patch: Omit<UpdateWorkItemData, 'external'> =
    existing.source !== 'native'
      ? { assetId: data.assetId, area: data.area, severity: data.severity, ownerId: data.ownerId }
      : rest
  if (external !== undefined && existing.source !== 'native') {
    throw new IntakeError('This item is mirrored from a connected tracker; its external reference comes from sync.')
  }
  const ref = external === undefined ? {}
    : external === null
      ? { origin: 'internal' as const, externalKey: null, externalUrl: null, externalData: {}, triageState: null, declineReason: null, triageNote: null, triagedById: null, triagedByKind: null, triagedAt: null }
      : await externalRefColumns(existing.productId, external, existing)

  const [item] = await db
    .update(workItems)
    .set({ ...patch, ...ref, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(workItems.id, id))
    .returning()
  if (item && patch.assetId !== undefined) await refreshSpecAssetLinks('work_item', id)
  if (item) await logAudit({ entityType: 'work_item', entityId: item.id, event: 'updated', actor, payload: { title: item.title } })
  if (item?.ownerId && item.ownerId !== existing.ownerId) {
    await logAudit({ entityType: 'work_item', entityId: item.id, event: 'assigned', actor, payload: { title: item.title, ownerId: item.ownerId } })
  }
  return item ?? null
}

export async function updateWorkItemStatus(id: string, status: WorkItemStatus, actor?: ArtifactActor) {
  const existing = await db.query.workItems.findFirst({ where: eq(workItems.id, id) })
  if (!existing) return null
  // Status is a mirrored field — change it in the external tracker instead.
  if (existing.source !== 'native') return null

  const [item] = await db
    .update(workItems)
    .set({ status, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(workItems.id, id))
    .returning()
  if (item) await logAudit({ entityType: 'work_item', entityId: item.id, event: 'status_changed', actor, payload: { title: item.title, status } })
  return item ?? null
}

export async function deleteWorkItem(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(workItems)
    .where(eq(workItems.id, id))
    .returning({ id: workItems.id, title: workItems.title, productId: workItems.productId })
  if (deleted) {
    await db.delete(specLinks).where(and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, id)))
    await logAudit({ entityType: 'work_item', entityId: deleted.id, event: 'deleted', actor, payload: { title: deleted.title }, productId: deleted.productId })
  }
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Plan assets (per-asset branch/PR tracking)
// ---------------------------------------------------------------------------
// Note: the deprecated code_plans.target_asset_ids array is not maintained by
// these mutations — the join table is the sole source of truth going forward.

export async function addPlanAsset(codePlanId: string, assetId: string, actor?: ArtifactActor) {
  const existing = await db.query.codePlanAssets.findFirst({
    where: and(eq(codePlanAssets.codePlanId, codePlanId), eq(codePlanAssets.assetId, assetId)),
  })
  if (existing) return existing
  const [row] = await db.insert(codePlanAssets).values({ codePlanId, assetId }).returning()
  await refreshSpecAssetLinks('code_plan', codePlanId)
  await logAudit({ entityType: 'code_plan', entityId: codePlanId, event: 'asset_added', actor, payload: { assetId } })
  await bumpPlanRevision(codePlanId, actor?.id)
  return row
}

export async function removePlanAsset(codePlanId: string, assetId: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(codePlanAssets)
    .where(and(eq(codePlanAssets.codePlanId, codePlanId), eq(codePlanAssets.assetId, assetId)))
    .returning({ id: codePlanAssets.id })
  if (deleted) {
    await logAudit({ entityType: 'code_plan', entityId: codePlanId, event: 'asset_removed', actor, payload: { assetId } })
    await bumpPlanRevision(codePlanId, actor?.id)
  }
  return deleted ?? null
}

type UpdatePlanAssetData = Partial<{
  branch: string | null
  prUrl: string | null
  prStatus: 'none' | 'draft' | 'open' | 'merged' | 'closed'
  notes: string | null
}>

export async function updatePlanAsset(codePlanId: string, assetId: string, data: UpdatePlanAssetData, actor?: ArtifactActor) {
  const [row] = await db
    .update(codePlanAssets)
    .set({ ...data, updatedAt: new Date() })
    .where(and(eq(codePlanAssets.codePlanId, codePlanId), eq(codePlanAssets.assetId, assetId)))
    .returning()
  if (row) await logAudit({ entityType: 'code_plan', entityId: codePlanId, event: 'asset_updated', actor, payload: { assetId, prStatus: data.prStatus } })
  return row ?? null
}

export async function linkWorkItemToPlan(workItemId: string, codePlanId: string, actor?: ArtifactActor) {
  const existing = await db.query.workItemCodePlans.findFirst({
    where: and(
      eq(workItemCodePlans.workItemId, workItemId),
      eq(workItemCodePlans.codePlanId, codePlanId),
    ),
  })
  if (existing) return existing
  const [link] = await db
    .insert(workItemCodePlans)
    .values({ workItemId, codePlanId, ...createdBy(actor) })
    .returning()
  await refreshSpecAssetLinks('work_item', workItemId)
  await logAudit({ entityType: 'work_item', entityId: workItemId, event: 'linked_to_plan', actor, payload: { codePlanId } })
  await bumpPlanRevision(codePlanId, actor?.id)
  return link
}

export async function unlinkWorkItemFromPlan(workItemId: string, codePlanId: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(workItemCodePlans)
    .where(
      and(
        eq(workItemCodePlans.workItemId, workItemId),
        eq(workItemCodePlans.codePlanId, codePlanId),
      ),
    )
    .returning({ id: workItemCodePlans.id })
  if (deleted) {
    await logAudit({ entityType: 'work_item', entityId: workItemId, event: 'unlinked_from_plan', actor, payload: { codePlanId } })
    await bumpPlanRevision(codePlanId, actor?.id)
  }
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Asset dependencies
// ---------------------------------------------------------------------------

type CreateAssetDependencyData = {
  sourceAssetId: string
  targetAssetId: string
  dependencyType: 'depends_on' | 'integrates_with' | 'aggregates'
  description?: string
}

export async function createAssetDependency(data: CreateAssetDependencyData, actor?: ArtifactActor) {
  if (data.sourceAssetId === data.targetAssetId) return null
  const existing = await db.query.assetDependencies.findFirst({
    where: and(
      eq(assetDependencies.sourceAssetId, data.sourceAssetId),
      eq(assetDependencies.targetAssetId, data.targetAssetId),
      eq(assetDependencies.dependencyType, data.dependencyType),
    ),
  })
  if (existing) return existing
  const [row] = await db.insert(assetDependencies).values({ ...data, ...createdBy(actor) }).returning()
  await logAudit({ entityType: 'asset_dependency', entityId: row.id, event: 'created', actor, payload: data })
  return row
}

export async function deleteAssetDependency(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(assetDependencies)
    .where(eq(assetDependencies.id, id))
    .returning({ id: assetDependencies.id, sourceAssetId: assetDependencies.sourceAssetId, targetAssetId: assetDependencies.targetAssetId })
  if (deleted) await logAudit({ entityType: 'asset_dependency', entityId: deleted.id, event: 'deleted', actor, payload: deleted, productId: await productIdFor({ assetId: deleted.sourceAssetId }) })
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

type CreateIntegrationData = {
  organizationId: string
  provider: string
  name: string
  authRef?: string
  token?: string
  config: Record<string, unknown>
}

export async function createIntegration(data: CreateIntegrationData, actor?: ArtifactActor) {
  const { token, ...columns } = data
  let tokenEncrypted: string | undefined
  if (token) {
    const { encryptToken } = await import('@/lib/integrations/secrets')
    tokenEncrypted = encryptToken(token)
  }
  const [row] = await db.insert(integrations).values({ ...columns, tokenEncrypted }).returning()
  await logAudit({ entityType: 'integration', entityId: row.id, event: 'created', actor, payload: { name: row.name, provider: row.provider } })
  return row
}

type UpdateIntegrationData = {
  name?: string
  authRef?: string | null
  /** New token to encrypt and store; undefined = keep existing credential. */
  token?: string
  config?: Record<string, unknown>
}

export { IntegrationScopeChangeError } from './integration-scope'

async function jiraScopeEdit(existing: IntegrationRow, next: IntegrationConfig, data: UpdateIntegrationData) {
  const { resolveConnectionToken } = await import('@/lib/integrations/secrets')
  const { resolveJiraSource, sameJiraSource } = await import('@/lib/integrations/jira')
  const before = existing.config as IntegrationConfig
  const token = data.token || resolveConnectionToken({
    ...existing,
    authRef: data.authRef === undefined ? existing.authRef : data.authRef,
  })
  if (!token) throw new IntegrationScopeChangeError('Provide a Jira credential to verify the new site or project.')

  try {
    const target = await resolveJiraSource({ token }, next)
    // A fresh lookup tells us which project owns a reusable key today.
    return { target, changed: !before.jiraSource || !sameJiraSource(before.jiraSource, target) }
  } catch (error) {
    throw new IntegrationScopeChangeError(error instanceof Error ? error.message : String(error))
  }
}

export async function updateIntegration(id: string, data: UpdateIntegrationData, actor?: ArtifactActor) {
  const { token, ...columns } = data
  const patch: Record<string, unknown> = { ...columns }
  let jiraEdit: { existing: IntegrationRow; changed: boolean } | undefined
  if (data.config) {
    const existing = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
    if (existing) {
      // Merge, so settings the edit form doesn't show (statusMap, typeLabelMap) survive.
      const before = (existing.config ?? {}) as Record<string, unknown>
      const next = { ...before, ...data.config }
      patch.config = next
      if (existing.provider === 'jira') {
        // Only source verification writes these IDs.
        next.jiraSource = before.jiraSource
        jiraEdit = { existing, changed: false }
        if (integrationScopeChanged(before, next)) {
          const { target, changed } = await jiraScopeEdit(existing, next, data)
          next.jiraSource = target
          jiraEdit.changed = changed
          if (changed) {
            patch.lastSyncAt = null
            patch.lastReconciledAt = null
          }
        }
      } else if (integrationScopeChanged(before, next)) {
        await assertIntegrationScopeCanChange(existing)
      }
    }
  }
  if (token) {
    const { encryptToken } = await import('@/lib/integrations/secrets')
    patch.tokenEncrypted = encryptToken(token)
  }
  const [row] = jiraEdit
    ? await db.transaction(async (tx) => {
      const rows = await tx.update(integrations).set(patch).where(jiraSyncSnapshot(jiraEdit.existing)).returning()
      if (!rows.length) throw new IntegrationScopeChangeError('The Jira connection changed while you were editing it. Reload and try again.')
      if (jiraEdit.changed) await assertIntegrationScopeCanChange(jiraEdit.existing, tx)
      return rows
    })
    : await db.update(integrations).set(patch).where(eq(integrations.id, id)).returning()
  if (row) await logAudit({ entityType: 'integration', entityId: row.id, event: 'updated', actor, payload: { name: row.name } })
  return row ?? null
}

export async function deleteIntegration(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(integrations)
    .where(eq(integrations.id, id))
    .returning({ id: integrations.id, name: integrations.name, organizationId: integrations.organizationId })
  if (deleted) await logAudit({ entityType: 'integration', entityId: deleted.id, event: 'deleted', actor, payload: { name: deleted.name }, organizationId: deleted.organizationId })
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Releases (releases-and-asset-history-spec.md, Phase B)
// ---------------------------------------------------------------------------

type CreateReleaseData = {
  productId: string
  name: string
  description?: string
  tags?: string[]
}

export async function createRelease(data: CreateReleaseData, userId: string, actorKind: 'user' | 'agent' = 'user') {
  const actor = { id: userId, kind: actorKind }
  const [release] = await db
    .insert(releases)
    .values({ ...data, ...createdBy(actor), creatorId: userId, status: 'planned' })
    .returning()
  await logAudit({ entityType: 'release', entityId: release.id, event: 'created', actor, payload: { name: release.name } })
  return release
}

type UpdateReleaseData = Partial<{
  name: string
  description: string
  tags: string[]
  status: ReleaseStatus
}>

export async function updateRelease(id: string, data: UpdateReleaseData, actor?: ArtifactActor) {
  const patch: Record<string, unknown> = { ...data, ...editedBy(actor), updatedAt: new Date() }
  // shippedAt tracks the status transition, not a separate edit.
  if (data.status === 'shipped') patch.shippedAt = new Date()
  if (data.status && data.status !== 'shipped') patch.shippedAt = null
  const [release] = await db.update(releases).set(patch).where(eq(releases.id, id)).returning()
  if (release) {
    if (data.status || data.name) await refreshReceipts({ releaseId: id })
    const event = data.status === 'shipped' ? 'shipped' : data.status ? 'status_changed' : 'updated'
    await logAudit({ entityType: 'release', entityId: release.id, event, actor, payload: { name: release.name, status: data.status } })
  }
  return release ?? null
}

export async function deleteRelease(id: string, actor?: ArtifactActor) {
  // code_plans.releaseId is ON DELETE SET NULL — plans are detached, never deleted.
  const [deleted] = await db.delete(releases).where(eq(releases.id, id)).returning({ id: releases.id, name: releases.name, productId: releases.productId })
  if (deleted) await logAudit({ entityType: 'release', entityId: deleted.id, event: 'deleted', actor, payload: { name: deleted.name }, productId: deleted.productId })
  return deleted ?? null
}

export async function attachPlanToRelease(codePlanId: string, releaseId: string, actor?: ArtifactActor) {
  const [plan] = await db
    .update(codePlans)
    .set({ releaseId, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(codePlans.id, codePlanId))
    .returning()
  if (plan) await refreshReceipts({ codePlanId })
  if (plan) await logAudit({ entityType: 'release', entityId: releaseId, event: 'plan_attached', actor, payload: { planId: codePlanId, planTitle: plan.title } })
  return plan ?? null
}

export async function detachPlanFromRelease(codePlanId: string, actor?: ArtifactActor) {
  const existing = await db.query.codePlans.findFirst({ where: eq(codePlans.id, codePlanId) })
  const [plan] = await db
    .update(codePlans)
    .set({ releaseId: null, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(codePlans.id, codePlanId))
    .returning()
  if (plan && existing?.releaseId) await refreshReceipts({ codePlanId })
  if (plan && existing?.releaseId) await logAudit({ entityType: 'release', entityId: existing.releaseId, event: 'plan_detached', actor, payload: { planId: codePlanId, planTitle: plan.title } })
  return plan ?? null
}

type SetReleaseAssetData = { version?: string | null; notes?: string | null }

/** Upsert the per-asset version stamp on a release. */
export async function setReleaseAsset(releaseId: string, assetId: string, data: SetReleaseAssetData = {}, actor?: ArtifactActor) {
  const existing = await db.query.releaseAssets.findFirst({
    where: and(eq(releaseAssets.releaseId, releaseId), eq(releaseAssets.assetId, assetId)),
  })
  let row
  if (existing) {
    ;[row] = await db
      .update(releaseAssets)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(releaseAssets.id, existing.id))
      .returning()
  } else {
    ;[row] = await db
      .insert(releaseAssets)
      .values({ releaseId, assetId, version: data.version ?? null, notes: data.notes ?? null })
      .returning()
  }
  if (data.version !== undefined) await refreshReceipts({ releaseId })
  if (row && data.version) await logAudit({ entityType: 'release', entityId: releaseId, event: 'asset_versioned', actor, payload: { assetId, version: data.version } })
  return row
}

export async function removeReleaseAsset(releaseId: string, assetId: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(releaseAssets)
    .where(and(eq(releaseAssets.releaseId, releaseId), eq(releaseAssets.assetId, assetId)))
    .returning({ id: releaseAssets.id })
  if (deleted) await refreshReceipts({ releaseId })
  if (deleted) await logAudit({ entityType: 'release', entityId: releaseId, event: 'asset_removed', actor, payload: { assetId } })
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Asset design log (releases-and-asset-history-spec.md, Phase C)
// ---------------------------------------------------------------------------

type CreateDesignNoteData = {
  assetId: string
  title: string
  body?: string
  releaseId?: string
  codePlanId?: string
  revisesSpecId?: string
  revisedSpecBody?: string
  expectedSpecVersion?: number
  authorKind?: 'user' | 'agent'
  authorId?: string
  /** A pattern decision filed with the note. Metadata only: CodePlans keeps no pattern catalog. */
  pattern?: DesignNotePattern
}

export async function createDesignNote(data: CreateDesignNoteData) {
  const { revisesSpecId, revisedSpecBody, expectedSpecVersion, ...noteData } = data
  if (!!revisesSpecId !== (revisedSpecBody !== undefined)) throw new Error('A spec revision requires revisesSpecId and revisedSpecBody')
  if (noteData.pattern !== undefined) noteData.pattern = designNotePatternInput.parse(noteData.pattern)
  const actor = data.authorId ? { id: data.authorId, kind: data.authorKind } : undefined
  const result = await db.transaction(async (tx) => {
    if (revisesSpecId) {
      const spec = await requireSpec(revisesSpecId, tx)
      const links = await tx.select().from(specLinks).where(eq(specLinks.specId, spec.id))
      if (!(await specAssetAnchors(spec, links, tx)).some((a) => a.assetId === data.assetId)) {
        throw new Error('The revised spec must be linked to this asset')
      }
    }
    const [note] = await tx.insert(assetDesignLog).values({ ...noteData, ...createdBy(actor), authorKind: data.authorKind ?? 'user' }).returning()
    const revision = revisesSpecId ? await reviseSpec(tx, revisesSpecId, { body: revisedSpecBody!, expectedVersion: expectedSpecVersion }, note.id, actor) : undefined
    return { ...note, revision, specEventId: revision?.events.find((e) => e.assetId === note.assetId)?.id }
  })
  await logAudit({ entityType: 'asset', entityId: data.assetId, event: 'design_note_added', actor, payload: { title: result.title } })
  const { revision, ...note } = result
  if (revision?.contentChanged) {
    await onSubjectRevised('spec', revision.spec.id, actor?.id)
    await auditSpec(revision.spec, 'revised', actor, { fromVersion: revision.spec.version - 1, toVersion: revision.spec.version, noteId: note.id })
  }
  return note
}

type UpdateDesignNoteData = Partial<Pick<CreateDesignNoteData, 'title' | 'body' | 'releaseId' | 'codePlanId'>>

export async function updateDesignNote(id: string, data: UpdateDesignNoteData, actor?: ArtifactActor) {
  const [note] = await db
    .update(assetDesignLog)
    .set({ ...data, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(assetDesignLog.id, id))
    .returning()
  if (note) await logAudit({ entityType: 'asset', entityId: note.assetId, event: 'design_note_updated', actor, payload: { title: note.title } })
  return note ?? null
}

export async function deleteDesignNote(id: string, actor?: ArtifactActor) {
  const [deleted] = await db
    .delete(assetDesignLog)
    .where(eq(assetDesignLog.id, id))
    .returning({ id: assetDesignLog.id, assetId: assetDesignLog.assetId, title: assetDesignLog.title })
  if (deleted) await logAudit({ entityType: 'asset', entityId: deleted.assetId, event: 'design_note_deleted', actor, payload: { title: deleted.title } })
  return deleted ?? null
}

// ---------------------------------------------------------------------------
// Asset capabilities (asset-record-spec.md, Phase A)
// ---------------------------------------------------------------------------

/**
 * Which version of a spec a delivery should pin by default: the current one
 * when an approval still covers its content, otherwise the latest approved
 * version (the agreed intent the work was built against), otherwise the
 * current one. Computed before the graduation transaction opens.
 */
async function defaultPinnedVersions(workItemId: string) {
  const linked = await db.select({ specId: specLinks.specId }).from(specLinks)
    .where(and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, workItemId)))
  const pins = new Map<string, number | null>()
  for (const { specId } of linked) {
    const [approved, v] = await Promise.all([lastApprovedVersion('spec', specId), subjectVersion('spec', specId)])
    pins.set(specId, approved === null || decisionIsCurrent(approved, v) ? null : approved)
  }
  return pins
}

/**
 * The plan that delivered a work item: the linked plan completed last, or
 * failing that one that is still going. Cancelled plans delivered nothing.
 */
function deliveringPlan<P extends { status: string; updatedAt: Date }>(plans: P[]): P | undefined {
  const newest = (status: string) => plans.filter((p) => p.status === status).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
  return newest('completed') ?? newest('active') ?? newest('draft')
}

/** Another delivery of the same work item got there first; its transaction rolls back. */
class AlreadyRecordedError extends Error {}

type GraduateOptions = {
  sourceSpecVersion?: number
  /** Add the delivery to this active capability on the item's asset instead of creating one. */
  capabilityId?: string
  /** One line saying what the delivery added. Defaults to the item's title. */
  summary?: string
}

/**
 * Record a resolved feature/enhancement in its asset's record: as a new
 * capability it introduced, or as an improvement to an existing one. The
 * delivery keeps the work item, the plan that delivered it and the spec
 * version. Idempotent per work item: an item backs at most one capability.
 */
export async function graduateWorkItem(workItemId: string, sourceSpecId?: string, actor?: ArtifactActor, opts: GraduateOptions = {}) {
  const approvedPins = await defaultPinnedVersions(workItemId)
  const recorded = async (conn: Pick<typeof db, 'select'>) => {
    const [row] = await conn.select({ capability: assetCapabilities, delivery: assetCapabilityDeliveries }).from(assetCapabilityDeliveries)
      .innerJoin(assetCapabilities, eq(assetCapabilityDeliveries.capabilityId, assetCapabilities.id))
      .where(eq(assetCapabilityDeliveries.workItemId, workItemId))
    return row ? { ...row, existed: true as const } : null
  }

  const result = await db.transaction(async (tx) => {
    const item = await tx.query.workItems.findFirst({ where: eq(workItems.id, workItemId) })
    if (!item) return { error: 'Work item not found' as const }
    if (item.status !== 'resolved') return { error: 'Only resolved work items graduate' as const }
    if (item.type !== 'feature' && item.type !== 'enhancement') {
      return { error: 'Only feature and enhancement items graduate — bugs and debt stay in their registers' as const }
    }
    if (!item.assetId) return { error: 'Work item has no asset — set one before graduating' as const }

    const existing = await recorded(tx)
    if (existing) return existing

    const linkedSpecs = await tx.select({ spec: specs }).from(specLinks)
      .innerJoin(specs, eq(specLinks.specId, specs.id))
      .where(and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, workItemId), eq(specs.productId, item.productId)))
    if (!sourceSpecId && linkedSpecs.length > 1) return { error: 'Multiple specs are linked; choose sourceSpecId explicitly' as const }
    const sourceSpec = sourceSpecId ? linkedSpecs.find((r) => r.spec.id === sourceSpecId)?.spec : linkedSpecs[0]?.spec
    if (sourceSpecId && !sourceSpec) return { error: 'sourceSpecId must be linked to this work item in its product' as const }
    if (opts.sourceSpecVersion !== undefined && (!sourceSpec || opts.sourceSpecVersion < 1 || opts.sourceSpecVersion > sourceSpec.version)) {
      return { error: 'sourceSpecVersion must be between 1 and the spec\'s current version' as const }
    }
    const pinnedVersion = sourceSpec ? opts.sourceSpecVersion ?? approvedPins.get(sourceSpec.id) ?? sourceSpec.version : undefined

    let capability = opts.capabilityId
      ? await tx.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, opts.capabilityId) })
      : undefined
    if (opts.capabilityId && (!capability || capability.assetId !== item.assetId || capability.status !== 'active')) {
      return { error: 'capabilityId must be an active capability on the work item\'s asset' as const }
    }

    const linkedPlans = await tx.select({ plan: codePlans }).from(workItemCodePlans)
      .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
      .where(eq(workItemCodePlans.workItemId, workItemId))
    const plan = deliveringPlan(linkedPlans.map((r) => r.plan))
    const release = plan?.releaseId
      ? await tx.query.releases.findFirst({ where: eq(releases.id, plan.releaseId) })
      : undefined
    const stamp = release
      ? await tx.query.releaseAssets.findFirst({
          where: and(eq(releaseAssets.releaseId, release.id), eq(releaseAssets.assetId, item.assetId)),
        })
      : undefined
    const originSummary = receiptText({ item: `WI: ${item.title}`, plan: plan?.title, release: release?.name, version: stamp?.version })

    const kind = capability ? 'improved' as const : 'introduced' as const
    if (!capability) {
      ;[capability] = await tx
        .insert(assetCapabilities)
        .values({
          ...createdBy(actor),
          assetId: item.assetId,
          title: item.title,
          description: item.description,
          area: item.area ?? undefined,
          source: 'graduated',
          // Only the previous release reads these; the delivery below is the receipt.
          sourceSpecId: sourceSpec?.id,
          sourceSpecVersion: pinnedVersion,
          originWorkItemId: item.id,
          originCodePlanId: plan?.id,
          originReleaseId: release?.id,
          originSummary,
        })
        .onConflictDoNothing()
        .returning()
      if (!capability) throw new AlreadyRecordedError()
    }
    const [delivery] = await tx
      .insert(assetCapabilityDeliveries)
      .values({
        ...createdBy(actor),
        capabilityId: capability.id,
        workItemId: item.id,
        codePlanId: plan?.id,
        kind,
        summary: opts.summary?.trim() || item.title,
        specId: sourceSpec?.id,
        specVersion: pinnedVersion,
        originSummary,
      })
      .onConflictDoNothing()
      .returning()
    if (!delivery) throw new AlreadyRecordedError()
    if (kind === 'improved') {
      ;[capability] = await tx.update(assetCapabilities).set({ ...editedBy(actor), updatedAt: new Date() })
        .where(eq(assetCapabilities.id, capability.id)).returning()
    }
    return { capability, delivery, existed: false as const }
  }).catch(async (e) => {
    const existing = e instanceof AlreadyRecordedError ? await recorded(db) : null
    if (!existing) throw e
    return existing
  })
  if (!('error' in result) && !result.existed) {
    await logAudit({
      entityType: 'asset', entityId: result.capability.assetId, actor,
      event: result.delivery.kind === 'improved' ? 'capability_improved' : 'capability_graduated',
      payload: { title: result.capability.title, capabilityId: result.capability.id, workItemId, summary: result.delivery.summary },
    })
  }
  return result
}

type UpdateCapabilityData = Partial<{ title: string; description: string; area: string | null }>

export async function updateCapability(id: string, data: UpdateCapabilityData, actor?: ArtifactActor) {
  const [row] = await db
    .update(assetCapabilities)
    .set({ ...data, ...editedBy(actor), updatedAt: new Date() })
    .where(eq(assetCapabilities.id, id))
    .returning()
  if (row) await logAudit({ entityType: 'asset', entityId: row.assetId, event: 'capability_updated', actor, payload: { title: row.title } })
  return row ?? null
}

/** Tombstone, not delete — "used to do X" is record too. */
export async function removeCapability(id: string, reason?: string, actor?: ArtifactActor) {
  const existing = await db.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, id) })
  if (!existing) return null
  const [row] = await db
    .update(assetCapabilities)
    .set({
      status: 'removed',
      removedAt: new Date(),
      ...editedBy(actor), updatedAt: new Date(),
      ...(reason ? { description: `${existing.description ? existing.description + '\n\n' : ''}**Removed:** ${reason}` } : {}),
    })
    .where(eq(assetCapabilities.id, id))
    .returning()
  if (row) await logAudit({ entityType: 'asset', entityId: row.assetId, event: 'capability_removed', actor, payload: { title: row.title } })
  return row
}
