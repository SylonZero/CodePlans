import { getAssetSpecs } from './specs'
import { decidedWorkItems, deliveriesOf, pendingProposalFor, type CapabilityDelivery } from './capability-deliveries'
import { changedSinceCheck, listRecordProposals } from './record-proposals'
import type { RecordChangeKind } from '@/lib/record-changes'
import { specDeliveries, type DeliveryState } from './review-state'
import type { DesignNotePattern } from '@/lib/review-metadata'
import { countsTowardProgress, itemTaskCounts, planTaskCounts, planTaskRows, planWorkItems, shownOnPlan, sortPlanTasks, unplannedWorkItemCount } from './plan-tasks'
import { sortTasks } from '@/lib/task-order'
import { specEvents } from './schema'
import { db } from './index'
import {
  products,
  assets,
  assetOwners,
  assetDependencies,
  codePlans,
  codePlanAssets,
  workItems,
  workItemCodePlans,
  tasks,
  users,
  organizations,
  organizationMembers,
  syncLog,
  integrations,
  releases,
  releaseAssets,
  assetDesignLog,
  assetCapabilities,
  recordProposals,
} from './schema'
import { asc, eq, and, sql, desc, or, inArray, notInArray, gte, isNotNull, isNull, count } from 'drizzle-orm'
import type {
  Product,
  Asset,
  AssetOwner,
  CodePlan,
  CodePlanStatus,
  CodePlanType,
  PlanAsset,
  Task,
  WorkItem,
  WorkItemType,
  WorkItemStatus,
  WorkItemSeverity,
  ItemSource,
  Organization,
  TeamMember,
  DashboardStats,
  ActivityItem,
  Release,
  ReleaseStatus,
  AssetType,
} from '@/lib/types'
import { effectiveLayer } from '@/lib/types'
import { planStaleReason } from '@/lib/work-item-buckets'
import { unplannedWorkItems } from '@/lib/task-groups'

// ---------------------------------------------------------------------------
// Access control
// ---------------------------------------------------------------------------

/**
 * Drizzle condition selecting the products a user may see.
 * Single source of truth for product visibility — every query goes through this.
 * Membership lives in organization_members (joined only); users.organizationId
 * is just a "current org" pointer and is deliberately not consulted here.
 *
 * Excludes archived products by default — pass `includeArchived: true` for
 * detail-style reads (viewing/restoring a specific product or something
 * beneath it), never for listing/picker/aggregate queries: an archived
 * product's plans, releases, work items, and assets all become unreachable
 * through this one check, with nothing on the child rows themselves touched.
 */
export async function productAccessWhere(userId: string, opts: { includeArchived?: boolean } = {}) {
  const { loadProductAccessContext, productVisibilitySql } = await import('./product-access')
  const ctx = await loadProductAccessContext(userId)
  return productVisibilitySql(userId, ctx, opts)
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export async function getDashboardStats(userId: string, productId?: string): Promise<DashboardStats> {
  const productFilter = await productAccessWhere(userId)

  const [productIds] = await Promise.all([
    db.select({ id: products.id }).from(products).where(productFilter),
  ])
  let ids = productIds.map((p) => p.id)
  if (productId) ids = ids.filter((id) => id === productId)

  if (ids.length === 0) {
    return {
      totalProducts: 0,
      totalAssets: 0,
      activePlans: 0,
      completedPlans: 0,
      totalTasks: 0,
      completedTasks: 0,
      tasksThisWeek: 0,
      velocity: 0,
    }
  }

  const [
    assetCount,
    activePlanCount,
    completedPlanCount,
    totalTaskCount,
    completedTaskCount,
    weekTaskCount,
  ] = await Promise.all([
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(assets)
      .where(and(inArray(assets.productId, ids), isNull(assets.archivedAt))),
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(codePlans)
      .where(
        and(
          inArray(codePlans.productId, ids),
          eq(codePlans.status, 'active')
        )
      ),
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(codePlans)
      .where(
        and(
          inArray(codePlans.productId, ids),
          eq(codePlans.status, 'completed')
        )
      ),
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(tasks)
      .leftJoin(codePlans, eq(tasks.codePlanId, codePlans.id))
      .leftJoin(workItems, eq(tasks.workItemId, workItems.id))
      .where(inArray(taskProductId, ids)),
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(tasks)
      .leftJoin(codePlans, eq(tasks.codePlanId, codePlans.id))
      .leftJoin(workItems, eq(tasks.workItemId, workItems.id))
      .where(
        and(
          inArray(taskProductId, ids),
          eq(tasks.status, 'done')
        )
      ),
    db
      .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(tasks)
      .leftJoin(codePlans, eq(tasks.codePlanId, codePlans.id))
      .leftJoin(workItems, eq(tasks.workItemId, workItems.id))
      .where(
        and(
          inArray(taskProductId, ids),
          eq(tasks.status, 'done'),
          gte(tasks.updatedAt, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))
        )
      ),
  ])

  const weekCount = weekTaskCount[0]?.count ?? 0

  return {
    totalProducts: ids.length,
    totalAssets: assetCount[0]?.count ?? 0,
    activePlans: activePlanCount[0]?.count ?? 0,
    completedPlans: completedPlanCount[0]?.count ?? 0,
    totalTasks: totalTaskCount[0]?.count ?? 0,
    completedTasks: completedTaskCount[0]?.count ?? 0,
    tasksThisWeek: weekCount,
    velocity: Math.round((weekCount / 1) * 10) / 10, // tasks per week (rolling 1 week)
  }
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export async function getProducts(
  userId: string,
  productId?: string,
  opts: { includeArchived?: boolean } = {},
): Promise<Product[]> {
  const accessFilter = await productAccessWhere(userId, opts)
  const productFilter = productId ? and(accessFilter, eq(products.id, productId)) : accessFilter

  const rows = await db
    .select({
      id: products.id,
      name: products.name,
      slug: products.slug,
      description: products.description,
      tags: products.tags,
      organizationId: products.organizationId,
      creatorId: products.creatorId,
      createdAt: products.createdAt,
      archivedAt: products.archivedAt,
      archivedById: products.archivedById,
      archivedByKind: products.archivedByKind,
      assetCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from assets where assets.product_id = products.id
      )`,
      activePlanCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from code_plans
        where code_plans.product_id = products.id and code_plans.status = 'active'
      )`,
      // Totals (not just active/open) — for the archive confirmation's blast-radius disclosure.
      planCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from code_plans where code_plans.product_id = products.id
      )`,
      releaseCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from releases where releases.product_id = products.id
      )`,
      workItemCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from work_items where work_items.product_id = products.id
      )`,
      specCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from specs where specs.product_id = products.id
      )`,
    })
    .from(products)
    .where(productFilter)
    .orderBy(desc(products.createdAt))

  return rows.map((r) => ({
    ...r,
    organizationId: r.organizationId ?? undefined,
    createdAt: r.createdAt.toISOString(),
    archivedAt: r.archivedAt?.toISOString() ?? null,
    assetCount: r.assetCount,
    activePlanCount: r.activePlanCount,
    planCount: r.planCount,
    releaseCount: r.releaseCount,
    workItemCount: r.workItemCount,
    specCount: r.specCount,
  }))
}

/** Owner rows (with user context) for a set of assets, keyed by asset id. */
async function ownersByAsset(assetIds: string[]): Promise<Map<string, AssetOwner[]>> {
  const map = new Map<string, AssetOwner[]>()
  if (assetIds.length === 0) return map
  const rows = await db
    .select({
      assetId: assetOwners.assetId,
      id: users.id,
      name: users.name,
      avatarUrl: users.avatarUrl,
    })
    .from(assetOwners)
    .innerJoin(users, eq(assetOwners.userId, users.id))
    .where(inArray(assetOwners.assetId, assetIds))
    .orderBy(users.name)
  for (const r of rows) {
    map.set(r.assetId, [
      ...(map.get(r.assetId) ?? []),
      { id: r.id, name: r.name, avatarUrl: r.avatarUrl ?? undefined },
    ])
  }
  return map
}

export async function getProduct(slug: string, userId: string): Promise<(Product & { assets: Asset[] }) | null> {
  const productFilter = and(eq(products.slug, slug), await productAccessWhere(userId, { includeArchived: true }))

  const product = await db.query.products.findFirst({ where: productFilter })
  if (!product) return null

  // Includes archived assets — the product page shows them in a separate
  // section (with a restore action) rather than hiding them entirely.
  const productAssets = await db.query.assets.findMany({
    where: eq(assets.productId, product.id),
    orderBy: desc(assets.createdAt),
  })

  const owners = await ownersByAsset(productAssets.map((a) => a.id))

  const [activePlanCount] = await db
    .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
    .from(codePlans)
    .where(and(eq(codePlans.productId, product.id), eq(codePlans.status, 'active')))

  // Severity-weighted score from open tech-debt work items, capped at 100.
  // Used as the asset's debt score unless a manual override is set.
  const debtRows = await db
    .select({ assetId: workItems.assetId, severity: workItems.severity })
    .from(workItems)
    .where(
      and(
        eq(workItems.productId, product.id),
        eq(workItems.type, 'tech_debt'),
        inArray(workItems.status, ['open', 'planned', 'in_progress']),
      ),
    )
  const DEBT_WEIGHT: Record<string, number> = { low: 3, medium: 8, high: 15, critical: 25 }
  const derivedByAsset = new Map<string, { score: number; count: number }>()
  for (const r of debtRows) {
    if (!r.assetId) continue
    const cur = derivedByAsset.get(r.assetId) ?? { score: 0, count: 0 }
    cur.score = Math.min(100, cur.score + (DEBT_WEIGHT[r.severity] ?? 8))
    cur.count += 1
    derivedByAsset.set(r.assetId, cur)
  }

  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    tags: product.tags,
    organizationId: product.organizationId ?? undefined,
    creatorId: product.creatorId,
    assetCount: productAssets.filter((a) => !a.archivedAt).length,
    activePlanCount: activePlanCount?.count ?? 0,
    createdAt: product.createdAt.toISOString(),
    archivedAt: product.archivedAt?.toISOString() ?? null,
    archivedById: product.archivedById,
    archivedByKind: product.archivedByKind,
    assets: productAssets.map((a) => ({
      id: a.id,
      productId: a.productId,
      name: a.name,
      type: a.type,
      description: a.description,
      tags: a.tags,
      health: a.health,
      techDebtScore: a.techDebtScore ?? undefined,
      derivedTechDebtScore: derivedByAsset.get(a.id)?.score,
      openDebtCount: derivedByAsset.get(a.id)?.count ?? 0,
      layer: a.layer ?? undefined,
      owners: owners.get(a.id) ?? [],
      repositoryUrl: a.repositoryUrl ?? undefined,
      repoPath: a.repoPath ?? undefined,
      documentationUrl: a.documentationUrl ?? undefined,
      dependencies: [], // asset_dependencies resolved separately when needed
      createdAt: a.createdAt.toISOString(),
      createdById: a.createdById,
      createdByKind: a.createdByKind,
      updatedById: a.updatedById,
      updatedByKind: a.updatedByKind,
      archivedAt: a.archivedAt?.toISOString() ?? null,
      archivedById: a.archivedById,
      archivedByKind: a.archivedByKind,
    })),
  }
}

// ---------------------------------------------------------------------------
// Code Plans
// ---------------------------------------------------------------------------

type PlanFilters = {
  productId?: string
  status?: 'draft' | 'active' | 'completed' | 'cancelled'
  type?: 'refactor' | 'feature' | 'improvement' | 'bugfix'
  /** Only meaningful paired with `productId` — e.g. showing an archived product's own plans on its detail page. */
  includeArchived?: boolean
}

export async function getCodePlans(userId: string, filters: PlanFilters = {}): Promise<(CodePlan & { productName: string })[]> {
  const productFilter = await productAccessWhere(userId, { includeArchived: filters.includeArchived })
  const accessibleProducts = await db.select({ id: products.id }).from(products).where(productFilter)
  const ids = accessibleProducts.map((p) => p.id)
  if (ids.length === 0) return []

  const conditions = [
    inArray(codePlans.productId, ids),
  ]
  if (filters.status) conditions.push(eq(codePlans.status, filters.status))
  if (filters.type) conditions.push(eq(codePlans.type, filters.type))
  if (filters.productId) conditions.push(eq(codePlans.productId, filters.productId))

  const rows = await db
    .select({
      id: codePlans.id,
      title: codePlans.title,
      description: codePlans.description,
      productId: codePlans.productId,
      type: codePlans.type,
      status: codePlans.status,
      revision: codePlans.revision,
      tags: codePlans.tags,
      startDate: codePlans.startDate,
      endDate: codePlans.endDate,
      deadline: codePlans.deadline,
      creatorId: codePlans.creatorId,
      ownerId: codePlans.ownerId,
      specUrl: codePlans.specUrl,
      releaseId: codePlans.releaseId,
      createdAt: codePlans.createdAt,
      updatedAt: codePlans.updatedAt,
      createdById: codePlans.createdById,
      createdByKind: codePlans.createdByKind,
      updatedById: codePlans.updatedById,
      updatedByKind: codePlans.updatedByKind,
      productName: products.name,
      releaseName: releases.name,
      releaseStatus: releases.status,
      ...planTaskCounts,
      unplannedWorkItemCount,
    })
    .from(codePlans)
    .innerJoin(products, eq(codePlans.productId, products.id))
    .leftJoin(releases, eq(codePlans.releaseId, releases.id))
    .where(and(...conditions))
    .orderBy(desc(codePlans.updatedAt))

  const planIds = rows.map((r) => r.id)
  // Assignees are derived from who's actually assigned to the plan's tasks —
  // not a separately-maintained list, so they can never drift from reality.
  const [assetLinks, taskAssigneeLinks] = planIds.length
    ? await Promise.all([
        db
          .select({ codePlanId: codePlanAssets.codePlanId, assetId: codePlanAssets.assetId })
          .from(codePlanAssets)
          .where(inArray(codePlanAssets.codePlanId, planIds)),
        planTaskRows(planIds),
      ])
    : [[], []]

  const assetsByPlan = new Map<string, string[]>()
  for (const l of assetLinks) {
    assetsByPlan.set(l.codePlanId, [...(assetsByPlan.get(l.codePlanId) ?? []), l.assetId])
  }
  const assigneesByPlan = new Map<string, Set<string>>()
  for (const l of taskAssigneeLinks) {
    if (!l.assigneeId) continue
    const set = assigneesByPlan.get(l.planId) ?? new Set<string>()
    set.add(l.assigneeId)
    assigneesByPlan.set(l.planId, set)
  }

  return rows.map((r) => ({
    ...r,
    ownerId: r.ownerId ?? undefined,
    specUrl: r.specUrl ?? undefined,
    releaseId: r.releaseId ?? undefined,
    releaseName: r.releaseName ?? undefined,
    releaseStatus: (r.releaseStatus as ReleaseStatus | null) ?? undefined,
    stale: planStaleReason(r) ?? undefined,
    targetAssetIds: assetsByPlan.get(r.id) ?? [],
    assigneeIds: [...(assigneesByPlan.get(r.id) ?? [])],
    startDate: r.startDate ?? undefined,
    endDate: r.endDate ?? undefined,
    deadline: r.deadline ?? undefined,
    taskCount: r.taskCount,
    completedTaskCount: r.completedTaskCount,
    progress: r.taskCount > 0 ? Math.round((r.completedTaskCount / r.taskCount) * 100) : 0,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }))
}

export type CodePlanDetail = CodePlan & {
  productName: string
  productSlug: string
  ownerName: string | null
  /** The plan's own tasks, then each linked work item's, in the order of `workItemGroups`. */
  tasks: Task[]
  /** Linked work items in the order their tasks are listed, including those without tasks. */
  workItemGroups: { id: string; title: string; type: WorkItemType; status: WorkItemStatus; source: ItemSource }[]
  assignees: { id: string; name: string }[]
  targetAssets: { id: string; name: string }[]
  planAssets: PlanAsset[]
}

export async function getCodePlan(id: string, userId: string): Promise<CodePlanDetail | null> {
  const plan = await db.query.codePlans.findFirst({ where: eq(codePlans.id, id) })
  if (!plan) return null

  // Org-scope guard: the plan's product must be visible to this user.
  const product = await db.query.products.findFirst({
    where: and(eq(products.id, plan.productId), await productAccessWhere(userId, { includeArchived: true })),
  })
  if (!product) return null

  const [unorderedTasks, linkedItems, planAssetRows] = await Promise.all([
    db.select().from(tasks).where(shownOnPlan(id)),
    planWorkItems(id),
    db
      .select({
        id: codePlanAssets.id,
        assetId: codePlanAssets.assetId,
        assetName: assets.name,
        branch: codePlanAssets.branch,
        prUrl: codePlanAssets.prUrl,
        prStatus: codePlanAssets.prStatus,
        notes: codePlanAssets.notes,
      })
      .from(codePlanAssets)
      .innerJoin(assets, eq(codePlanAssets.assetId, assets.id))
      .where(eq(codePlanAssets.codePlanId, id)),
  ])

  // The plan's own tasks, then each linked work item's.
  const planTasks = sortPlanTasks(unorderedTasks, linkedItems.map((i) => i.id))
  const itemOf = new Map(linkedItems.map((i) => [i.id, i]))
  const resolvedAssets = planAssetRows.map((r) => ({ id: r.assetId, name: r.assetName }))

  // Assignees are derived from who's actually assigned to the plan's tasks —
  // not a separately-maintained list, so they can never drift from reality.
  const assigneeIds = [...new Set(planTasks.map((t) => t.assigneeId).filter((x): x is string => !!x))]
  const resolvedAssignees = assigneeIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, assigneeIds))
    : []

  const taskCount = planTasks.filter((t) => countsTowardProgress(t, t.workItemId ? itemOf.get(t.workItemId)?.status : null)).length
  const completedTaskCount = planTasks.filter((t) => t.status === 'done').length

  return {
    id: plan.id,
    title: plan.title,
    description: plan.description,
    productId: plan.productId,
    productName: product.name,
    productSlug: product.slug,
    type: plan.type,
    status: plan.status,
    revision: plan.revision,
    ownerId: plan.ownerId ?? undefined,
    ownerName: plan.ownerId
      ? ((await db.query.users.findFirst({ where: eq(users.id, plan.ownerId) }))?.name ?? null)
      : null,
    specUrl: plan.specUrl ?? undefined,
    releaseId: plan.releaseId ?? undefined,
    source: plan.source as ItemSource,
    connectionId: plan.connectionId ?? undefined,
    externalKey: plan.externalKey ?? undefined,
    externalUrl: plan.externalUrl ?? undefined,
    tags: plan.tags,
    targetAssetIds: resolvedAssets.map((a) => a.id),
    startDate: plan.startDate ?? undefined,
    endDate: plan.endDate ?? undefined,
    deadline: plan.deadline ?? undefined,
    creatorId: plan.creatorId,
    createdById: plan.createdById,
    createdByKind: plan.createdByKind,
    updatedById: plan.updatedById,
    updatedByKind: plan.updatedByKind,
    assigneeIds: resolvedAssignees.map((u) => u.id),
    taskCount,
    completedTaskCount,
    unplannedWorkItemCount: unplannedWorkItems(linkedItems, planTasks).length,
    workItemGroups: linkedItems.map((i) => ({ ...i, source: i.source as ItemSource })),
    progress: taskCount > 0 ? Math.round((completedTaskCount / taskCount) * 100) : 0,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
    tasks: planTasks.map((t) => ({
      id: t.id,
      codePlanId: t.codePlanId,
      workItemId: t.workItemId,
      workItemTitle: t.workItemId ? itemOf.get(t.workItemId)?.title : undefined,
      assetId: t.assetId ?? undefined,
      title: t.title,
      description: t.description,
      status: t.status,
      source: t.source as ItemSource,
      externalKey: t.externalKey ?? undefined,
      externalUrl: t.externalUrl ?? undefined,
      priority: t.priority,
      tags: t.tags,
      assigneeId: t.assigneeId ?? undefined,
      percentComplete: t.percentComplete ?? undefined,
      startDate: t.startDate ?? undefined,
      endDate: t.endDate ?? undefined,
      estimatedEffort: t.estimatedEffort ?? undefined,
      actualEffort: t.actualEffort ?? undefined,
      createdById: t.createdById,
      createdByKind: t.createdByKind,
      updatedById: t.updatedById,
      updatedByKind: t.updatedByKind,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
    assignees: resolvedAssignees,
    targetAssets: resolvedAssets,
    planAssets: planAssetRows.map((r) => ({
      id: r.id,
      assetId: r.assetId,
      assetName: r.assetName,
      branch: r.branch ?? undefined,
      prUrl: r.prUrl ?? undefined,
      prStatus: r.prStatus,
      notes: r.notes ?? undefined,
    })),
  }
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

type TaskFilters = {
  planId?: string
  /** One work item's own tasks, in their order. */
  workItemId?: string
  assigneeId?: string
  productId?: string
  status?: 'not_started' | 'in_progress' | 'done'
}

export type TaskWithContext = Task & {
  /**
   * The plan the task is seen through: its own plan or, for a work item's
   * task, the plan asked for, else the item's most current plan. Null when the
   * item is in no plan.
   */
  planId: string | null
  planTitle: string | null
  planStatus: CodePlanStatus | null
  assetName: string | null
  assigneeName: string | null
}

// A task's product is its owner's.
export const taskProductId = sql`coalesce(${codePlans.productId}, ${workItems.productId})`

/** The plan each work item's tasks are seen through: `planId` when given, else active before draft before finished. */
async function contextPlans(workItemIds: string[], planId?: string) {
  const out = new Map<string, { id: string; title: string; status: CodePlanStatus }>()
  if (!workItemIds.length) return out
  const links = await db
    .select({ workItemId: workItemCodePlans.workItemId, id: codePlans.id, title: codePlans.title, status: codePlans.status })
    .from(workItemCodePlans)
    .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
    .where(and(inArray(workItemCodePlans.workItemId, workItemIds), planId ? eq(codePlans.id, planId) : undefined))
    .orderBy(asc(workItemCodePlans.createdAt))
  const rank: CodePlanStatus[] = ['active', 'draft', 'completed', 'cancelled']
  for (const { workItemId, ...plan } of links) {
    const current = out.get(workItemId)
    if (!current || rank.indexOf(plan.status) < rank.indexOf(current.status)) out.set(workItemId, plan)
  }
  return out
}

export async function getTasks(userId: string, filters: TaskFilters = {}): Promise<TaskWithContext[]> {
  // One work item's tasks stay readable with it after its product is archived.
  const productFilter = await productAccessWhere(userId, { includeArchived: !!filters.workItemId })
  const accessibleProducts = await db.select({ id: products.id }).from(products).where(productFilter)
  const ids = accessibleProducts.map((p) => p.id)
  if (ids.length === 0) return []

  const conditions = [
    inArray(taskProductId, filters.productId ? ids.filter((id) => id === filters.productId) : ids),
  ]
  if (filters.status) conditions.push(eq(tasks.status, filters.status))
  if (filters.planId) conditions.push(shownOnPlan(filters.planId))
  if (filters.workItemId) conditions.push(eq(tasks.workItemId, filters.workItemId))
  if (filters.assigneeId) conditions.push(eq(tasks.assigneeId, filters.assigneeId))

  const rows = await db
    .select({
      id: tasks.id,
      codePlanId: tasks.codePlanId,
      workItemId: tasks.workItemId,
      workItemTitle: workItems.title,
      position: tasks.position,
      assetId: tasks.assetId,
      title: tasks.title,
      description: tasks.description,
      status: tasks.status,
      priority: tasks.priority,
      tags: tasks.tags,
      assigneeId: tasks.assigneeId,
      percentComplete: tasks.percentComplete,
      startDate: tasks.startDate,
      endDate: tasks.endDate,
      estimatedEffort: tasks.estimatedEffort,
      actualEffort: tasks.actualEffort,
      source: tasks.source,
      externalKey: tasks.externalKey,
      externalUrl: tasks.externalUrl,
      createdAt: tasks.createdAt,
      updatedAt: tasks.updatedAt,
      createdById: tasks.createdById,
      createdByKind: tasks.createdByKind,
      updatedById: tasks.updatedById,
      updatedByKind: tasks.updatedByKind,
      planTitle: codePlans.title,
      planStatus: codePlans.status,
      assetName: assets.name,
      assigneeName: users.name,
    })
    .from(tasks)
    .leftJoin(codePlans, eq(tasks.codePlanId, codePlans.id))
    .leftJoin(workItems, eq(tasks.workItemId, workItems.id))
    .leftJoin(assets, eq(tasks.assetId, assets.id))
    .leftJoin(users, eq(tasks.assigneeId, users.id))
    .where(and(...conditions))
    .orderBy(desc(tasks.updatedAt))

  const itemPlans = await contextPlans([...new Set(rows.flatMap((r) => r.workItemId ?? []))], filters.planId)
  const planOf = (r: (typeof rows)[number]) => r.codePlanId
    ? { id: r.codePlanId, title: r.planTitle, status: r.planStatus }
    : itemPlans.get(r.workItemId!) ?? { id: null, title: null, status: null }

  return (filters.workItemId ? sortTasks(rows) : rows).map((r) => ({
    id: r.id,
    codePlanId: r.codePlanId,
    workItemId: r.workItemId,
    workItemTitle: r.workItemTitle ?? undefined,
    assetId: r.assetId ?? undefined,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    tags: r.tags,
    assigneeId: r.assigneeId ?? undefined,
    percentComplete: r.percentComplete ?? undefined,
    startDate: r.startDate ?? undefined,
    endDate: r.endDate ?? undefined,
    estimatedEffort: r.estimatedEffort ?? undefined,
    actualEffort: r.actualEffort ?? undefined,
    source: r.source as ItemSource,
    externalKey: r.externalKey ?? undefined,
    externalUrl: r.externalUrl ?? undefined,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    createdById: r.createdById,
    createdByKind: r.createdByKind,
    updatedById: r.updatedById,
    updatedByKind: r.updatedByKind,
    planId: planOf(r).id,
    planTitle: planOf(r).title,
    planStatus: planOf(r).status,
    assetName: r.assetName,
    assigneeName: r.assigneeName,
  }))
}

// ---------------------------------------------------------------------------
// Work Items
// ---------------------------------------------------------------------------

export type WorkItemFilters = {
  productId?: string
  assetId?: string
  type?: WorkItemType
  status?: WorkItemStatus
  planId?: string
  severity?: WorkItemSeverity
  origin?: 'internal' | 'external'
  triageState?: 'untriaged' | 'accepted' | 'declined' | 'needs_info'
  /** Items carrying this tag (exact match). */
  tag?: string
}

export type WorkItemWithContext = WorkItem & {
  productName: string
  productSlug: string
  assetName: string | null
  ownerName: string | null
  linkedPlans: { id: string; title: string; status: CodePlanStatus }[]
  /** The item's own tasks. */
  taskCount: number
  completedTaskCount: number
}

type WorkItemRow = {
  taskCount: number
  completedTaskCount: number
  id: string
  productId: string
  assetId: string | null
  area: string | null
  parentId: string | null
  type: WorkItemType
  title: string
  description: string
  status: WorkItemStatus
  severity: WorkItemSeverity
  tags: string[]
  reporterId: string | null
  ownerId: string | null
  ownerName: string | null
  specUrl: string | null
  source: string // ItemSource — plain text column in pg mode
  externalKey: string | null
  externalUrl: string | null
  externalDeleted: boolean
  externalData: unknown
  origin: string
  triageState: string | null
  declineReason: string | null
  triageNote: string | null
  triagedAt: Date | null
  triagedByKind: string | null
  triagedByName: string | null
  createdAt: Date
  updatedAt: Date
  createdById: string | null
  createdByKind: string | null
  updatedById: string | null
  updatedByKind: string | null
  productName: string
  productSlug: string
  assetName: string | null
}

function mapWorkItemRow(
  r: WorkItemRow,
  linkedPlans: { id: string; title: string; status: CodePlanStatus }[],
): WorkItemWithContext {
  return {
    id: r.id,
    productId: r.productId,
    assetId: r.assetId ?? undefined,
    area: r.area ?? undefined,
    parentId: r.parentId ?? undefined,
    type: r.type,
    title: r.title,
    description: r.description,
    status: r.status,
    severity: r.severity,
    tags: r.tags,
    reporterId: r.reporterId ?? undefined,
    ownerId: r.ownerId ?? undefined,
    ownerName: r.ownerName,
    specUrl: r.specUrl ?? undefined,
    source: r.source as ItemSource,
    externalKey: r.externalKey ?? undefined,
    externalUrl: r.externalUrl ?? undefined,
    externalDeleted: !!r.externalDeleted || undefined,
    origin: r.origin === 'external' ? 'external' : 'internal',
    triageState: (r.triageState ?? undefined) as WorkItem['triageState'],
    declineReason: r.declineReason ?? undefined,
    triageNote: r.triageNote ?? undefined,
    triagedAt: r.triagedAt ? new Date(r.triagedAt).toISOString() : undefined,
    triagedByKind: r.triagedByKind ?? undefined,
    triagedByName: r.triagedByName ?? undefined,
    externalState: ((r.externalData ?? {}) as { state?: string }).state ?? undefined,
    externalAuthor: ((r.externalData ?? {}) as { author?: string }).author ?? undefined,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    createdById: r.createdById,
    createdByKind: r.createdByKind,
    updatedById: r.updatedById,
    updatedByKind: r.updatedByKind,
    productName: r.productName,
    productSlug: r.productSlug,
    assetName: r.assetName,
    linkedPlans,
    taskCount: r.taskCount,
    completedTaskCount: r.completedTaskCount,
  }
}

async function linkedPlansByItem(itemIds: string[]) {
  const map = new Map<string, { id: string; title: string; status: CodePlanStatus }[]>()
  if (itemIds.length === 0) return map
  const rows = await db
    .select({
      workItemId: workItemCodePlans.workItemId,
      id: codePlans.id,
      title: codePlans.title,
      status: codePlans.status,
    })
    .from(workItemCodePlans)
    .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
    .where(inArray(workItemCodePlans.workItemId, itemIds))
  for (const r of rows) {
    map.set(r.workItemId, [...(map.get(r.workItemId) ?? []), { id: r.id, title: r.title, status: r.status }])
  }
  return map
}

export async function getWorkItems(userId: string, filters: WorkItemFilters = {}): Promise<WorkItemWithContext[]> {
  const productFilter = await productAccessWhere(userId)
  const accessibleProducts = await db.select({ id: products.id }).from(products).where(productFilter)
  const ids = accessibleProducts.map((p) => p.id)
  if (ids.length === 0) return []

  const conditions = [inArray(workItems.productId, ids)]
  if (filters.productId) conditions.push(eq(workItems.productId, filters.productId))
  if (filters.assetId) conditions.push(eq(workItems.assetId, filters.assetId))
  if (filters.type) conditions.push(eq(workItems.type, filters.type))
  if (filters.status) conditions.push(eq(workItems.status, filters.status))
  if (filters.severity) conditions.push(eq(workItems.severity, filters.severity))
  if (filters.origin) conditions.push(eq(workItems.origin, filters.origin))
  if (filters.triageState) conditions.push(eq(workItems.triageState, filters.triageState))
  if (filters.planId) {
    conditions.push(
      inArray(
        workItems.id,
        db
          .select({ id: workItemCodePlans.workItemId })
          .from(workItemCodePlans)
          .where(eq(workItemCodePlans.codePlanId, filters.planId)),
      ),
    )
  }

  const rows = await db
    .select({
      ...workItemColumns(),
      productName: products.name,
      productSlug: products.slug,
      assetName: assets.name,
      ownerName: users.name,
    })
    .from(workItems)
    .innerJoin(products, eq(workItems.productId, products.id))
    .leftJoin(assets, eq(workItems.assetId, assets.id))
    .leftJoin(users, eq(workItems.ownerId, users.id))
    .where(and(...conditions))
    .orderBy(desc(workItems.updatedAt))

  // Tags are an array column (pg text[] / sqlite json), so filter in memory.
  const matched = filters.tag ? rows.filter((r) => r.tags.includes(filters.tag!)) : rows
  const plansMap = await linkedPlansByItem(matched.map((r) => r.id))
  return matched.map((r) => mapWorkItemRow(r, plansMap.get(r.id) ?? []))
}

export async function getWorkItem(id: string, userId: string): Promise<WorkItemWithContext | null> {
  const rows = await db
    .select({
      ...workItemColumns(),
      productName: products.name,
      productSlug: products.slug,
      assetName: assets.name,
      ownerName: users.name,
    })
    .from(workItems)
    .innerJoin(products, eq(workItems.productId, products.id))
    .leftJoin(assets, eq(workItems.assetId, assets.id))
    .leftJoin(users, eq(workItems.ownerId, users.id))
    .where(and(eq(workItems.id, id), await productAccessWhere(userId, { includeArchived: true })))

  const row = rows[0]
  if (!row) return null
  const plansMap = await linkedPlansByItem([row.id])
  return mapWorkItemRow(row, plansMap.get(row.id) ?? [])
}

function workItemColumns() {
  return {
    ...itemTaskCounts,
    id: workItems.id,
    productId: workItems.productId,
    assetId: workItems.assetId,
    area: workItems.area,
    parentId: workItems.parentId,
    type: workItems.type,
    title: workItems.title,
    description: workItems.description,
    status: workItems.status,
    severity: workItems.severity,
    tags: workItems.tags,
    reporterId: workItems.reporterId,
    ownerId: workItems.ownerId,
    specUrl: workItems.specUrl,
    source: workItems.source,
    externalKey: workItems.externalKey,
    externalUrl: workItems.externalUrl,
    externalDeleted: workItems.externalDeleted,
    externalData: workItems.externalData,
    origin: workItems.origin,
    triageState: workItems.triageState,
    declineReason: workItems.declineReason,
    triageNote: workItems.triageNote,
    triagedAt: workItems.triagedAt,
    triagedByKind: workItems.triagedByKind,
    triagedByName: sql<string | null>`(select ${users.name} from ${users} where ${users.id} = ${workItems.triagedById})`,
    createdAt: workItems.createdAt,
    updatedAt: workItems.updatedAt,
    createdById: workItems.createdById,
    createdByKind: workItems.createdByKind,
    updatedById: workItems.updatedById,
    updatedByKind: workItems.updatedByKind,
  }
}

/** Flat list of accessible products, by name — for the product switcher. */
export async function getProductOptions(userId: string): Promise<{ id: string; name: string; slug: string }[]> {
  return db
    .select({ id: products.id, name: products.name, slug: products.slug })
    .from(products)
    .where(await productAccessWhere(userId))
    .orderBy(products.name)
}

/** Flat list of assets across accessible products — for dropdowns. */
export async function getAssetOptions(
  userId: string,
): Promise<{ id: string; name: string; productId: string }[]> {
  const productFilter = await productAccessWhere(userId)
  return db
    .select({ id: assets.id, name: assets.name, productId: assets.productId })
    .from(assets)
    .innerJoin(products, eq(assets.productId, products.id))
    .where(and(productFilter, isNull(assets.archivedAt)))
    .orderBy(assets.name)
}

export type AssetDebtInfo = {
  id: string
  health: 'healthy' | 'warning' | 'critical'
  /** Manual override score, when set. */
  techDebtScore: number | null
  owners: AssetOwner[]
}

/** Health, manual debt-score override, and owners for accessible assets — for the tech debt register. */
export async function getAssetDebtInfo(userId: string): Promise<AssetDebtInfo[]> {
  const productFilter = await productAccessWhere(userId)
  const rows = await db
    .select({ id: assets.id, health: assets.health, techDebtScore: assets.techDebtScore })
    .from(assets)
    .innerJoin(products, eq(assets.productId, products.id))
    .where(and(productFilter, isNull(assets.archivedAt)))
  const owners = await ownersByAsset(rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, owners: owners.get(r.id) ?? [] }))
}

export type OwnedAsset = {
  id: string
  name: string
  type: Asset['type']
  productName: string
  productSlug: string
  health: 'healthy' | 'warning' | 'critical'
  /** Manual override when set, otherwise severity-weighted from open tech debt. */
  effectiveDebtScore: number
  openDebtCount: number
  openItemCount: number
}

/** Assets the user owns, with health and debt rollups — for My Work. */
/** Assets the user is declared code owner of, limited to products they can see (and the scoped product, if given). */
export async function getOwnedAssets(userId: string, opts: { productId?: string } = {}): Promise<OwnedAsset[]> {
  const rows = await db
    .select({
      id: assets.id,
      name: assets.name,
      type: assets.type,
      health: assets.health,
      techDebtScore: assets.techDebtScore,
      productName: products.name,
      productSlug: products.slug,
    })
    .from(assetOwners)
    .innerJoin(assets, eq(assetOwners.assetId, assets.id))
    .innerJoin(products, eq(assets.productId, products.id))
    .where(and(
      eq(assetOwners.userId, userId),
      isNull(assets.archivedAt),
      await productAccessWhere(userId),
      opts.productId ? eq(assets.productId, opts.productId) : undefined,
    ))
    .orderBy(assets.name)
  if (rows.length === 0) return []

  const itemRows = await db
    .select({ assetId: workItems.assetId, type: workItems.type, severity: workItems.severity })
    .from(workItems)
    .where(
      and(
        inArray(workItems.assetId, rows.map((r) => r.id)),
        inArray(workItems.status, ['open', 'planned', 'in_progress']),
      ),
    )
  const DEBT_WEIGHT: Record<string, number> = { low: 3, medium: 8, high: 15, critical: 25 }
  const rollup = new Map<string, { debtScore: number; debtCount: number; itemCount: number }>()
  for (const r of itemRows) {
    if (!r.assetId) continue
    const cur = rollup.get(r.assetId) ?? { debtScore: 0, debtCount: 0, itemCount: 0 }
    cur.itemCount += 1
    if (r.type === 'tech_debt') {
      cur.debtCount += 1
      cur.debtScore = Math.min(100, cur.debtScore + (DEBT_WEIGHT[r.severity] ?? 8))
    }
    rollup.set(r.assetId, cur)
  }

  return rows
    .map((r) => {
      const roll = rollup.get(r.id)
      return {
        id: r.id,
        name: r.name,
        type: r.type,
        productName: r.productName,
        productSlug: r.productSlug,
        health: r.health,
        effectiveDebtScore: r.techDebtScore ?? roll?.debtScore ?? 0,
        openDebtCount: roll?.debtCount ?? 0,
        openItemCount: roll?.itemCount ?? 0,
      }
    })
    .sort((a, b) => b.effectiveDebtScore - a.effectiveDebtScore)
}

export type AssetPlanRow = {
  planId: string
  planTitle: string
  planStatus: CodePlanStatus
  planType: CodePlanType
  branch?: string
  prUrl?: string
  prStatus: PlanAsset['prStatus']
  /** Per-plan join notes: what this plan does to this asset. */
  notes?: string
}

export type AssetDependencyRow = {
  edgeId: string
  /** upstream: this asset depends on the listed one; downstream: the listed one depends on this asset. */
  direction: 'upstream' | 'downstream'
  assetId: string
  assetName: string
  assetType: Asset['type']
  health: 'healthy' | 'warning' | 'critical'
  owners: AssetOwner[]
  dependencyType: 'depends_on' | 'integrates_with' | 'aggregates'
  description: string | null
}

export type AssetDetail = Asset & {
  productName: string
  productSlug: string
  owners: AssetOwner[]
  derivedTechDebtScore: number
  openDebtCount: number
  plans: AssetPlanRow[]
  dependencyEdges: AssetDependencyRow[]
}

/** Everything the asset detail page needs in one call. */
export async function getAssetDetail(id: string, userId: string): Promise<AssetDetail | null> {
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, id) })
  if (!asset) return null

  // Org-scope guard: the asset's product must be visible to this user.
  const product = await db.query.products.findFirst({
    where: and(eq(products.id, asset.productId), await productAccessWhere(userId, { includeArchived: true })),
  })
  if (!product) return null

  const [debtRows, planRows, upstreamRows, downstreamRows] = await Promise.all([
    db
      .select({ severity: workItems.severity })
      .from(workItems)
      .where(
        and(
          eq(workItems.assetId, id),
          eq(workItems.type, 'tech_debt'),
          inArray(workItems.status, ['open', 'planned', 'in_progress']),
        ),
      ),
    db
      .select({
        planId: codePlans.id,
        planTitle: codePlans.title,
        planStatus: codePlans.status,
        planType: codePlans.type,
        branch: codePlanAssets.branch,
        prUrl: codePlanAssets.prUrl,
        prStatus: codePlanAssets.prStatus,
        notes: codePlanAssets.notes,
      })
      .from(codePlanAssets)
      .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
      .where(eq(codePlanAssets.assetId, id))
      .orderBy(desc(codePlans.updatedAt)),
    db
      .select({
        edgeId: assetDependencies.id,
        assetId: assets.id,
        assetName: assets.name,
        assetType: assets.type,
        health: assets.health,
        dependencyType: assetDependencies.dependencyType,
        description: assetDependencies.description,
      })
      .from(assetDependencies)
      .innerJoin(assets, eq(assetDependencies.targetAssetId, assets.id))
      .where(and(eq(assetDependencies.sourceAssetId, id), isNull(assets.archivedAt))),
    db
      .select({
        edgeId: assetDependencies.id,
        assetId: assets.id,
        assetName: assets.name,
        assetType: assets.type,
        health: assets.health,
        dependencyType: assetDependencies.dependencyType,
        description: assetDependencies.description,
      })
      .from(assetDependencies)
      .innerJoin(assets, eq(assetDependencies.sourceAssetId, assets.id))
      .where(and(eq(assetDependencies.targetAssetId, id), isNull(assets.archivedAt))),
  ])

  const owners = await ownersByAsset([
    id,
    ...upstreamRows.map((r) => r.assetId),
    ...downstreamRows.map((r) => r.assetId),
  ])

  const DEBT_WEIGHT: Record<string, number> = { low: 3, medium: 8, high: 15, critical: 25 }
  const derivedScore = Math.min(
    100,
    debtRows.reduce((sum, r) => sum + (DEBT_WEIGHT[r.severity] ?? 8), 0),
  )

  const edge = (direction: 'upstream' | 'downstream') => (r: (typeof upstreamRows)[number]): AssetDependencyRow => ({
    edgeId: r.edgeId,
    direction,
    assetId: r.assetId,
    assetName: r.assetName,
    assetType: r.assetType,
    health: r.health,
    owners: owners.get(r.assetId) ?? [],
    dependencyType: r.dependencyType,
    description: r.description,
  })

  return {
    id: asset.id,
    productId: asset.productId,
    name: asset.name,
    type: asset.type,
    description: asset.description,
    tags: asset.tags,
    health: asset.health,
    techDebtScore: asset.techDebtScore ?? undefined,
    derivedTechDebtScore: derivedScore,
    openDebtCount: debtRows.length,
    notes: asset.notes ?? undefined,
    layer: asset.layer ?? undefined,
    owners: owners.get(id) ?? [],
    repositoryUrl: asset.repositoryUrl ?? undefined,
    repoPath: asset.repoPath ?? undefined,
    documentationUrl: asset.documentationUrl ?? undefined,
    dependencies: upstreamRows.map((r) => r.assetId),
    createdAt: asset.createdAt.toISOString(),
    createdById: asset.createdById,
    createdByKind: asset.createdByKind,
    updatedById: asset.updatedById,
    updatedByKind: asset.updatedByKind,
    archivedAt: asset.archivedAt?.toISOString() ?? null,
    archivedById: asset.archivedById,
    archivedByKind: asset.archivedByKind,
    productName: product.name,
    productSlug: product.slug,
    plans: planRows.map((r) => ({
      planId: r.planId,
      planTitle: r.planTitle,
      planStatus: r.planStatus,
      planType: r.planType,
      branch: r.branch ?? undefined,
      prUrl: r.prUrl ?? undefined,
      prStatus: r.prStatus,
      notes: r.notes ?? undefined,
    })),
    dependencyEdges: [...upstreamRows.map(edge('upstream')), ...downstreamRows.map(edge('downstream'))],
  }
}

// ---------------------------------------------------------------------------
// Asset history (releases-and-asset-history-spec.md, Phase A — derived only)
// ---------------------------------------------------------------------------

export type AssetHistoryEntry = {
  /** Synthetic, stable within a render: `${kind}:${entityId}`. */
  id: string
  kind: 'plan_completed' | 'work_item_resolved' | 'debt_opened' | 'debt_resolved' | 'release_stamp' | 'design_note' | 'spec_linked' | 'spec_updated' | 'record_decision'
  timestamp: string
  title: string
  planId?: string
  planType?: CodePlanType
  branch?: string
  prUrl?: string
  prStatus?: PlanAsset['prStatus']
  workItemId?: string
  itemType?: WorkItemType
  severity?: WorkItemSeverity
  area?: string
  /** release_stamp: the version this release stamped on the asset. */
  releaseId?: string
  version?: string | number
  specId?: string
  specTitle?: string
  specType?: string
  specVersion?: number
  fromVersion?: number
  toVersion?: number
  specEventId?: string
  /** design_note fields. */
  noteId?: string
  body?: string
  /** The pattern decision a design note records, when it records one. */
  pattern?: DesignNotePattern
  authorKind?: 'user' | 'agent'
  authorName?: string
  /** record_decision: what was decided about the record. authorName decided it; body is the reason, when there is one. */
  recordChange?: RecordChangeKind
  recordStatus?: 'accepted' | 'rejected'
  /** Anchor chip for design notes recorded against a plan. */
  planTitle?: string
}

/**
 * The asset's timeline, projected from existing rows — plans delivered to it
 * (via code_plan_assets), work items resolved against it, and debt opened on it.
 * Plan completion times prefer the sync_log `completed` event when one exists;
 * everything else uses row timestamps as the event-time proxy (resolution is
 * almost always the last touch on a work item).
 */
export async function getAssetHistory(assetId: string, userId: string): Promise<AssetHistoryEntry[] | null> {
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) })
  if (!asset) return null

  // Org-scope guard, same as getAssetDetail.
  const product = await db.query.products.findFirst({
    where: and(eq(products.id, asset.productId), await productAccessWhere(userId, { includeArchived: true })),
  })
  if (!product) return null

  const [planRows, itemRows, stampRows, noteRows] = await Promise.all([
    db
      .select({
        planId: codePlans.id,
        title: codePlans.title,
        planType: codePlans.type,
        updatedAt: codePlans.updatedAt,
        branch: codePlanAssets.branch,
        prUrl: codePlanAssets.prUrl,
        prStatus: codePlanAssets.prStatus,
      })
      .from(codePlanAssets)
      .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
      .where(and(eq(codePlanAssets.assetId, assetId), eq(codePlans.status, 'completed'))),
    db
      .select({
        id: workItems.id,
        title: workItems.title,
        itemType: workItems.type,
        status: workItems.status,
        severity: workItems.severity,
        area: workItems.area,
        createdAt: workItems.createdAt,
        updatedAt: workItems.updatedAt,
      })
      .from(workItems)
      .where(eq(workItems.assetId, assetId)),
    // Version tick marks: shipped releases that stamped this asset.
    db
      .select({
        releaseId: releases.id,
        releaseName: releases.name,
        version: releaseAssets.version,
        shippedAt: releases.shippedAt,
        updatedAt: releases.updatedAt,
      })
      .from(releaseAssets)
      .innerJoin(releases, eq(releaseAssets.releaseId, releases.id))
      .where(and(eq(releaseAssets.assetId, assetId), eq(releases.status, 'shipped'))),
    db
      .select({
        noteId: assetDesignLog.id,
        title: assetDesignLog.title,
        body: assetDesignLog.body,
        pattern: assetDesignLog.pattern,
        authorKind: assetDesignLog.authorKind,
        authorName: users.name,
        releaseId: assetDesignLog.releaseId,
        codePlanId: assetDesignLog.codePlanId,
        planTitle: codePlans.title,
        createdAt: assetDesignLog.createdAt,
      })
      .from(assetDesignLog)
      .leftJoin(users, eq(assetDesignLog.authorId, users.id))
      .leftJoin(codePlans, eq(assetDesignLog.codePlanId, codePlans.id))
      .where(eq(assetDesignLog.assetId, assetId)),
  ])

  const completedAt = new Map<string, Date>()
  if (planRows.length > 0) {
    const events = await db
      .select({ entityId: syncLog.entityId, createdAt: syncLog.createdAt })
      .from(syncLog)
      .where(
        and(
          eq(syncLog.entityType, 'code_plan'),
          eq(syncLog.event, 'completed'),
          inArray(
            syncLog.entityId,
            planRows.map((r) => r.planId),
          ),
        ),
      )
      .orderBy(desc(syncLog.createdAt))
    // Rows are newest-first; keep the latest completion per plan (re-completes win).
    for (const e of events) if (!completedAt.has(e.entityId)) completedAt.set(e.entityId, e.createdAt)
  }

  const entries: AssetHistoryEntry[] = []

  for (const r of planRows) {
    entries.push({
      id: `plan_completed:${r.planId}`,
      kind: 'plan_completed',
      timestamp: (completedAt.get(r.planId) ?? r.updatedAt).toISOString(),
      title: r.title,
      planId: r.planId,
      planType: r.planType,
      branch: r.branch ?? undefined,
      prUrl: r.prUrl ?? undefined,
      prStatus: r.prStatus,
    })
  }

  for (const r of itemRows) {
    if (r.itemType === 'tech_debt') {
      entries.push({
        id: `debt_opened:${r.id}`,
        kind: 'debt_opened',
        timestamp: r.createdAt.toISOString(),
        title: r.title,
        workItemId: r.id,
        itemType: r.itemType,
        severity: r.severity,
        area: r.area ?? undefined,
      })
    }
    if (r.status === 'resolved') {
      entries.push({
        id: `${r.itemType === 'tech_debt' ? 'debt_resolved' : 'work_item_resolved'}:${r.id}`,
        kind: r.itemType === 'tech_debt' ? 'debt_resolved' : 'work_item_resolved',
        timestamp: r.updatedAt.toISOString(),
        title: r.title,
        workItemId: r.id,
        itemType: r.itemType,
        severity: r.severity,
        area: r.area ?? undefined,
      })
    }
  }

  for (const r of stampRows) {
    entries.push({
      id: `release_stamp:${r.releaseId}`,
      kind: 'release_stamp',
      timestamp: (r.shippedAt ?? r.updatedAt).toISOString(),
      title: r.releaseName,
      releaseId: r.releaseId,
      version: r.version ?? undefined,
    })
  }

  for (const r of noteRows) {
    entries.push({
      id: `design_note:${r.noteId}`,
      kind: 'design_note',
      timestamp: r.createdAt.toISOString(),
      title: r.title,
      noteId: r.noteId,
      body: r.body,
      ...(r.pattern ? { pattern: r.pattern } : {}),
      authorKind: r.authorKind as 'user' | 'agent',
      authorName: r.authorName ?? undefined,
      releaseId: r.releaseId ?? undefined,
      planId: r.codePlanId ?? undefined,
      planTitle: r.planTitle ?? undefined,
    })
  }

  for (const p of await listRecordProposals([assetId])) {
    if (p.status === 'pending' || !p.decidedAt) continue
    entries.push({
      id: `record_decision:${p.id}`, kind: 'record_decision', timestamp: p.decidedAt, title: p.subject,
      recordChange: p.kind, recordStatus: p.status, body: p.reason, authorName: p.decidedBy, authorKind: p.decidedByKind,
      planId: p.codePlan?.id, planTitle: p.codePlan?.title, workItemId: p.workItems[0]?.id,
    })
  }

  const events = await db.select().from(specEvents).where(eq(specEvents.assetId, assetId))
  for (const e of events) {
    entries.push({ id: `spec_event:${e.id}`, kind: e.kind as 'spec_linked' | 'spec_updated',
      timestamp: e.createdAt.toISOString(), title: e.specTitle, specId: e.specId, specTitle: e.specTitle,
      specType: e.specType, version: e.toVersion, specVersion: e.toVersion, fromVersion: e.fromVersion ?? undefined, toVersion: e.toVersion,
      noteId: e.noteId ?? undefined, planId: e.planId ?? undefined, workItemId: e.workItemId ?? undefined,
    })
    if (e.noteId) {
      const note = entries.find((n) => n.kind === 'design_note' && n.noteId === e.noteId)
      if (note) note.specEventId = e.id
    }
  }
  entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  return entries
}

// ---------------------------------------------------------------------------
// Asset dependencies & impact analysis
// ---------------------------------------------------------------------------

export type DependencyEdge = {
  id: string
  sourceAssetId: string
  sourceAssetName: string
  targetAssetId: string
  targetAssetName: string
  dependencyType: 'depends_on' | 'integrates_with' | 'aggregates'
  description: string | null
}

/** All dependency edges between assets of one product. */
export async function getProductDependencyEdges(productId: string): Promise<DependencyEdge[]> {
  const rows = await db
    .select({
      id: assetDependencies.id,
      sourceAssetId: assetDependencies.sourceAssetId,
      sourceAssetName: assets.name,
      targetAssetId: assetDependencies.targetAssetId,
      targetAssetName: sql<string>`(select name from assets a2 where a2.id = ${assetDependencies.targetAssetId})`,
      dependencyType: assetDependencies.dependencyType,
      description: assetDependencies.description,
    })
    .from(assetDependencies)
    .innerJoin(assets, eq(assetDependencies.sourceAssetId, assets.id))
    .where(and(eq(assets.productId, productId), isNull(assets.archivedAt)))
  return rows
}

export type ImpactedAsset = {
  id: string
  name: string
  type: string
  health: string
  viaAssetId: string
  viaAssetName: string
  dependencyType: 'depends_on' | 'integrates_with' | 'aggregates'
}

/**
 * Impact analysis for a plan: assets that depend on (or integrate with) the
 * plan's target assets, excluding the targets themselves. These are the
 * blast radius of the change.
 */
export async function getImpactedAssets(planId: string): Promise<ImpactedAsset[]> {
  const targets = await db
    .select({ assetId: codePlanAssets.assetId })
    .from(codePlanAssets)
    .where(eq(codePlanAssets.codePlanId, planId))
  const targetIds = targets.map((t) => t.assetId)
  if (targetIds.length === 0) return []

  const rows = await db
    .select({
      id: assets.id,
      name: assets.name,
      type: assets.type,
      health: assets.health,
      viaAssetId: assetDependencies.targetAssetId,
      viaAssetName: sql<string>`(select name from assets a2 where a2.id = ${assetDependencies.targetAssetId})`,
      dependencyType: assetDependencies.dependencyType,
    })
    .from(assetDependencies)
    .innerJoin(assets, eq(assetDependencies.sourceAssetId, assets.id))
    .where(and(inArray(assetDependencies.targetAssetId, targetIds), isNull(assets.archivedAt)))

  // Targets themselves are being changed deliberately — not "impact".
  const targetSet = new Set(targetIds)
  return rows.filter((r) => !targetSet.has(r.id))
}

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export type AnalyticsInsight = {
  kind: 'debt' | 'velocity' | 'deadline'
  title: string
  description: string
}

export type AnalyticsData = {
  velocityByWeek: { week: string; completed: number; created: number }[]
  tasksByType: { name: string; value: number }[]
  effortByMonth: { month: string; estimated: number; actual: number }[]
  techDebtByProduct: { name: string; score: number }[]
  avgCycleTimeDays: number | null
  estimationAccuracy: number | null
  insights: AnalyticsInsight[]
}

const PLAN_TYPE_FOR_ITEM: Record<WorkItemType, CodePlanType> = {
  feature: 'feature', bug: 'bugfix', enhancement: 'improvement', ux: 'improvement', tech_debt: 'refactor',
}

const PLAN_TYPE_LABELS: Record<string, string> = {
  feature: 'Feature',
  refactor: 'Refactor',
  bugfix: 'Bug Fix',
  improvement: 'Improvement',
}

export async function getAnalytics(userId: string, productId?: string): Promise<AnalyticsData> {
  const productFilter = await productAccessWhere(userId)
  const accessible = await db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(productFilter)
  let scoped = accessible
  if (productId) scoped = scoped.filter((p) => p.id === productId)
  const ids = scoped.map((p) => p.id)

  const empty: AnalyticsData = {
    velocityByWeek: [],
    tasksByType: [],
    effortByMonth: [],
    techDebtByProduct: [],
    avgCycleTimeDays: null,
    estimationAccuracy: null,
    insights: [],
  }
  if (ids.length === 0) return empty

  const [taskRows, assetRows, debtRows, activePlans] = await Promise.all([
    db
      .select({
        status: tasks.status,
        estimatedEffort: tasks.estimatedEffort,
        actualEffort: tasks.actualEffort,
        createdAt: tasks.createdAt,
        updatedAt: tasks.updatedAt,
        planType: codePlans.type,
        itemType: workItems.type,
      })
      .from(tasks)
      .leftJoin(codePlans, eq(tasks.codePlanId, codePlans.id))
      .leftJoin(workItems, eq(tasks.workItemId, workItems.id))
      .where(inArray(taskProductId, ids)),
    db
      .select({
        id: assets.id,
        name: assets.name,
        productId: assets.productId,
        techDebtScore: assets.techDebtScore,
      })
      .from(assets)
      .where(and(inArray(assets.productId, ids), isNull(assets.archivedAt))),
    db
      .select({ assetId: workItems.assetId, severity: workItems.severity })
      .from(workItems)
      .where(
        and(
          inArray(workItems.productId, ids),
          eq(workItems.type, 'tech_debt'),
          inArray(workItems.status, ['open', 'planned', 'in_progress']),
        ),
      ),
    db
      .select({
        id: codePlans.id,
        title: codePlans.title,
        deadline: codePlans.deadline,
      })
      .from(codePlans)
      .where(and(inArray(codePlans.productId, ids), eq(codePlans.status, 'active'))),
  ])

  // --- Velocity: last 8 weeks, completed vs created ---
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000
  const now = Date.now()
  const velocityByWeek = Array.from({ length: 8 }, (_, i) => {
    const start = now - (8 - i) * WEEK_MS
    const end = start + WEEK_MS
    const completed = taskRows.filter(
      (t) => t.status === 'done' && t.updatedAt.getTime() >= start && t.updatedAt.getTime() < end,
    ).length
    const created = taskRows.filter(
      (t) => t.createdAt.getTime() >= start && t.createdAt.getTime() < end,
    ).length
    return { week: `W${i + 1}`, completed, created }
  })

  // --- Tasks by plan type (percentages) ---
  const typeCounts = new Map<string, number>()
  for (const t of taskRows) {
    // A work item's tasks count under the plan type that matches the item.
    const type = t.planType ?? PLAN_TYPE_FOR_ITEM[t.itemType!]
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1)
  }
  const totalTyped = taskRows.length
  const tasksByType = [...typeCounts.entries()]
    .map(([type, count]) => ({
      name: PLAN_TYPE_LABELS[type] ?? type,
      value: totalTyped > 0 ? Math.round((count / totalTyped) * 100) : 0,
    }))
    .sort((a, b) => b.value - a.value)

  // --- Effort estimation accuracy by month (done tasks with both values) ---
  const MONTHS = 6
  const monthKeys: string[] = []
  const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short' })
  const byMonth = new Map<string, { estimated: number; actual: number }>()
  for (let i = MONTHS - 1; i >= 0; i--) {
    const d = new Date()
    d.setDate(1)
    d.setMonth(d.getMonth() - i)
    const key = `${d.getFullYear()}-${d.getMonth()}`
    monthKeys.push(key)
    byMonth.set(key, { estimated: 0, actual: 0 })
  }
  const measured = taskRows.filter(
    (t) => t.status === 'done' && t.estimatedEffort != null && t.actualEffort != null,
  )
  for (const t of measured) {
    const key = `${t.updatedAt.getFullYear()}-${t.updatedAt.getMonth()}`
    const bucket = byMonth.get(key)
    if (!bucket) continue
    bucket.estimated += t.estimatedEffort!
    bucket.actual += t.actualEffort!
  }
  const effortByMonth = monthKeys.map((key) => {
    const [year, month] = key.split('-').map(Number)
    return {
      month: monthLabel.format(new Date(year, month, 1)),
      ...byMonth.get(key)!,
    }
  })

  // --- Estimation accuracy: % of measured tasks within 20% of estimate ---
  const withEstimate = measured.filter((t) => t.estimatedEffort! > 0)
  const withinVariance = withEstimate.filter(
    (t) => Math.abs(t.actualEffort! - t.estimatedEffort!) / t.estimatedEffort! <= 0.2,
  )
  const estimationAccuracy =
    withEstimate.length > 0 ? Math.round((withinVariance.length / withEstimate.length) * 100) : null

  // --- Cycle time: created → done, days ---
  const doneTasks = taskRows.filter((t) => t.status === 'done')
  const avgCycleTimeDays =
    doneTasks.length > 0
      ? Math.round(
          (doneTasks.reduce((sum, t) => sum + (t.updatedAt.getTime() - t.createdAt.getTime()), 0) /
            doneTasks.length /
            (24 * 60 * 60 * 1000)) *
            10,
        ) / 10
      : null

  // --- Tech debt by product (effective score = manual ?? derived) ---
  const DEBT_WEIGHT: Record<string, number> = { low: 3, medium: 8, high: 15, critical: 25 }
  const derivedByAsset = new Map<string, number>()
  for (const r of debtRows) {
    if (!r.assetId) continue
    derivedByAsset.set(
      r.assetId,
      Math.min(100, (derivedByAsset.get(r.assetId) ?? 0) + (DEBT_WEIGHT[r.severity] ?? 8)),
    )
  }
  const techDebtByProduct = scoped
    .map((p) => {
      const productAssets = assetRows.filter((a) => a.productId === p.id)
      const scores = productAssets
        .map((a) => a.techDebtScore ?? derivedByAsset.get(a.id))
        .filter((s): s is number => s != null)
      return {
        name: p.name,
        score: scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
      }
    })
    .sort((a, b) => b.score - a.score)

  // --- Insights (computed, not canned) ---
  const insights: AnalyticsInsight[] = []
  const worstAsset = assetRows
    .map((a) => ({ ...a, effective: a.techDebtScore ?? derivedByAsset.get(a.id) ?? 0 }))
    .sort((a, b) => b.effective - a.effective)[0]
  if (worstAsset && worstAsset.effective >= 40) {
    insights.push({
      kind: 'debt',
      title: `${worstAsset.name} needs attention`,
      description: `Highest tech debt score (${worstAsset.effective}). Consider scheduling a refactor plan.`,
    })
  }
  const recent = velocityByWeek.slice(4).reduce((s, w) => s + w.completed, 0)
  const prior = velocityByWeek.slice(0, 4).reduce((s, w) => s + w.completed, 0)
  if (prior > 0 && recent !== prior) {
    const pct = Math.round(((recent - prior) / prior) * 100)
    insights.push({
      kind: 'velocity',
      title: pct > 0 ? 'Velocity trending up' : 'Velocity trending down',
      description: `${Math.abs(pct)}% ${pct > 0 ? 'more' : 'fewer'} tasks completed in the last 4 weeks vs the prior 4.`,
    })
  }
  const today = new Date().toISOString().slice(0, 10)
  const overdue = activePlans.filter((p) => p.deadline && p.deadline < today)
  if (overdue.length > 0) {
    insights.push({
      kind: 'deadline',
      title: `${overdue.length} active plan${overdue.length > 1 ? 's' : ''} past deadline`,
      description: overdue
        .slice(0, 2)
        .map((p) => `"${p.title}"`)
        .join(', ') + ' — consider re-scoping or updating the deadline.',
    })
  }

  return {
    velocityByWeek,
    tasksByType,
    effortByMonth,
    techDebtByProduct,
    avgCycleTimeDays,
    estimationAccuracy,
    insights,
  }
}

// ---------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------

/** "via agent (key: laptop-claude)" for review actions an agent carried; nothing for the app. */
export function viaPhrase(payload: Record<string, unknown>) {
  if (payload.via !== 'agent') return ''
  return payload.viaKeyName ? ` via agent (key: ${payload.viaKeyName})` : ' via agent'
}

/** Review actions in the feed, worded so an agent-recorded one never reads like a click in the app. */
function reviewActivity(entityType: string, event: string, payload: Record<string, unknown>): { type: ActivityItem['type']; title: string } | null {
  const noun = entityType === 'spec' ? 'a spec' : 'a code plan'
  const v = typeof payload.version === 'number' ? ` (v${payload.version})` : ''
  const via = viaPhrase(payload)
  const type: ActivityItem['type'] = entityType === 'spec' ? 'spec_updated' : 'plan_updated'
  const note = typeof payload.ratificationNote === 'string' ? payload.ratificationNote : ''
  switch (event) {
    case 'review_requested': return { type, title: `${Array.isArray(payload.added) ? 'added reviewers to' : 'requested a review of'} ${noun}${v}${payload.retroactive ? ' (retroactive)' : ''}${via}` }
    case 'review_approved': return payload.ratified
      ? { type, title: `ratified approval of ${noun}${v}${via}${note ? ` — "${note.length > 120 ? `${note.slice(0, 120)}…` : note}"` : ''}` }
      : { type, title: `approved ${noun}${v}${via}` }
    case 'review_changes_requested': return { type, title: `requested changes to ${noun}${v}${via}` }
    case 'review_commented': return { type, title: `commented on the review of ${noun}${via}` }
    case 'review_withdrawn': return { type, title: `withdrew the review of ${noun}${via}` }
    case 'review_reviewer_removed': return { type, title: `removed a reviewer from ${noun}${via}` }
    default: return null
  }
}

/** Maps a sync_log row onto the feed's presentation type + verb. */
function activityPresentation(entityType: string, event: string, payload: Record<string, unknown>): { type: ActivityItem['type']; title: string } | null {
  if (event.startsWith('review_') && (entityType === 'spec' || entityType === 'code_plan')) return reviewActivity(entityType, event, payload)
  if (entityType === 'code_plan') {
    if (event === 'created') return { type: 'plan_created', title: 'created a code plan' }
    if (event === 'activated') return { type: 'plan_activated', title: 'activated a code plan' }
    if (event === 'completed') return { type: 'plan_completed', title: 'completed a code plan' }
    if (event === 'deleted') return { type: 'plan_updated', title: 'deleted a code plan' }
    return { type: 'plan_updated', title: 'updated a code plan' }
  }
  if (entityType === 'task') {
    if (event === 'created') return { type: 'task_created', title: 'added a task' }
    if (event === 'completed') return { type: 'task_completed', title: 'completed a task' }
    if (event === 'deleted') return { type: 'task_completed', title: 'deleted a task' }
    return null
  }
  if (entityType === 'asset') {
    if (event === 'created') return { type: 'asset_added', title: 'added an asset' }
    if (event === 'deleted') return { type: 'asset_added', title: 'deleted an asset' }
    if (event === 'capability_graduated') return { type: 'item_resolved', title: 'graduated a capability into an asset record' }
    if (event === 'capability_improved') return { type: 'item_resolved', title: 'added a delivery to a capability in an asset record' }
    if (event === 'capability_updated') return { type: 'item_updated', title: 'updated a capability in an asset record' }
    if (event === 'capability_verified') return { type: 'item_updated', title: 'checked a capability in an asset record' }
    if (event === 'record_change_proposed') return { type: 'item_updated', title: 'proposed a change to an asset record' }
    if (event === 'record_change_rejected') return { type: 'item_updated', title: 'rejected a proposed change to an asset record' }
    if (event === 'record_no_change') return { type: 'item_updated', title: 'decided a work item changed nothing in an asset record' }
    if (event === 'capability_removed') return { type: 'item_updated', title: 'removed a capability from an asset record' }
    return null
  }
  if (entityType === 'product') {
    if (event === 'created') return { type: 'asset_added', title: 'created a product' }
    if (event === 'deleted') return { type: 'asset_added', title: 'deleted a product' }
    return null
  }
  if (entityType === 'release') {
    if (event === 'created') return { type: 'plan_created', title: 'created a release' }
    if (event === 'shipped') return { type: 'plan_completed', title: 'shipped a release' }
    if (event === 'plan_attached') return { type: 'plan_updated', title: 'attached a plan to a release' }
    if (event === 'asset_versioned') return { type: 'plan_updated', title: 'stamped an asset version on a release' }
    if (event === 'deleted') return { type: 'plan_updated', title: 'deleted a release' }
    return { type: 'plan_updated', title: 'updated a release' }
  }
  if (entityType === 'work_item') {
    if (event === 'created') return { type: 'item_created', title: 'created a work item' }
    if (event === 'status_changed' && payload.status === 'resolved') {
      return { type: 'item_resolved', title: 'resolved a work item' }
    }
    if (event === 'linked_to_plan') return { type: 'item_linked', title: 'linked a work item to a plan' }
    if (event === 'unlinked_from_plan') return { type: 'item_linked', title: 'unlinked a work item from a plan' }
    if (event === 'deleted') return { type: 'item_updated', title: 'deleted a work item' }
    return { type: 'item_updated', title: 'updated a work item' }
  }
  if (entityType === 'spec') {
    const v = typeof payload.version === 'number' ? ` (v${payload.version})` : ''
    if (event === 'created') return { type: 'spec_updated', title: 'created a spec' }
    if (event === 'revised') return { type: 'spec_updated', title: `revised a spec${v}` }
    if (event === 'activated') return { type: 'spec_updated', title: `activated a spec${v}` }
    if (event === 'superseded') return { type: 'spec_updated', title: 'superseded a spec' }
    if (event === 'linked') return { type: 'item_linked', title: 'linked a spec' }
    if (event === 'archived' || event === 'status_changed') return { type: 'spec_updated', title: 'changed a spec\'s status' }
    return null
  }
  return null
}

/**
 * Recent events in the person's workspaces, on products they can see. An event
 * whose product was deleted (or never recorded) can't be checked any more, so
 * only the workspace's admins and whoever did it see that one.
 */
export async function getActivityFeed(userId: string, limit = 15, opts: { productId?: string } = {}): Promise<ActivityItem[]> {
  const { loadProductAccessContext, productVisibilitySql } = await import('./product-access')
  const access = await loadProductAccessContext(userId)
  const { orgIds, adminOrgIds } = access
  if (orgIds.length === 0) return []
  const visible = db.select({ id: products.id }).from(products).where(productVisibilitySql(userId, access))
  const existing = db.select({ id: products.id }).from(products)

  const rows = await db
    .select({
      id: syncLog.id,
      entityType: syncLog.entityType,
      event: syncLog.event,
      payload: syncLog.payload,
      actorId: syncLog.actorId,
      actorName: users.name,
      createdAt: syncLog.createdAt,
    })
    .from(syncLog)
    .leftJoin(users, eq(syncLog.actorId, users.id))
    .where(and(
      inArray(syncLog.organizationId, orgIds),
      or(
        inArray(syncLog.productId, visible),
        and(
          or(isNull(syncLog.productId), notInArray(syncLog.productId, existing)),
          or(eq(syncLog.actorId, userId), adminOrgIds.length ? inArray(syncLog.organizationId, adminOrgIds) : undefined),
        ),
      ),
      opts.productId ? eq(syncLog.productId, opts.productId) : undefined,
    ))
    .orderBy(desc(syncLog.createdAt))
    .limit(limit * 2) // headroom: some rows don't map to a feed entry

  const items: ActivityItem[] = []
  for (const r of rows) {
    const payload = (r.payload ?? {}) as Record<string, unknown>
    const presentation = activityPresentation(r.entityType, r.event, payload)
    if (!presentation) continue
    items.push({
      id: r.id,
      type: presentation.type,
      title: presentation.title,
      description: String(payload.title ?? payload.name ?? ''),
      userId: r.actorId ?? '',
      userName: r.actorName ?? 'Sync',
      timestamp: r.createdAt.toISOString(),
    })
    if (items.length >= limit) break
  }
  return items
}

// ---------------------------------------------------------------------------
// Organization & Team
// ---------------------------------------------------------------------------

export async function getOrganization(id: string): Promise<(Organization & { memberCount: number }) | null> {
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, id) })
  if (!org) return null

  const [memberRow] = await db
    .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.organizationId, id), sql`${organizationMembers.joinedAt} is not null`))

  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    ownerId: org.ownerId,
    memberCount: memberRow?.count ?? 0,
    createdAt: org.createdAt.toISOString(),
  }
}

export async function getTeamMembers(orgId: string): Promise<TeamMember[]> {
  const rows = await db
    .select({
      id: organizationMembers.id,
      userId: organizationMembers.userId,
      organizationId: organizationMembers.organizationId,
      role: organizationMembers.role,
      joinedAt: organizationMembers.joinedAt,
      userName: users.name,
      userEmail: users.email,
      userAvatarUrl: users.avatarUrl,
      userCreatedAt: users.createdAt,
    })
    .from(organizationMembers)
    .innerJoin(users, eq(organizationMembers.userId, users.id))
    .where(and(
      eq(organizationMembers.organizationId, orgId),
      sql`${organizationMembers.joinedAt} is not null`
    ))
    .orderBy(organizationMembers.joinedAt)

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    organizationId: r.organizationId,
    role: r.role,
    joinedAt: r.joinedAt!.toISOString(),
    user: {
      id: r.userId,
      email: r.userEmail,
      name: r.userName,
      avatarUrl: r.userAvatarUrl ?? undefined,
      role: r.role,
      organizationId: r.organizationId,
      createdAt: r.userCreatedAt.toISOString(),
    },
  }))
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

export type IntegrationSummary = {
  id: string
  provider: string
  name: string
  authRef: string | null
  config: Record<string, unknown>
  status: string
  credential: 'stored' | 'env_set' | 'env_missing' | 'none'
  lastSyncAt: string | null
  /** The last sync stopped at its limit, so there is more to import. */
  hasMoreToSync: boolean
  lastError: string | null
  mirroredCount: number
}

export async function getIntegrations(orgId: string): Promise<IntegrationSummary[]> {
  const rows = await db
    .select({
      id: integrations.id,
      provider: integrations.provider,
      name: integrations.name,
      authRef: integrations.authRef,
      tokenEncrypted: integrations.tokenEncrypted,
      config: integrations.config,
      status: integrations.status,
      lastSyncAt: integrations.lastSyncAt,
      syncResumeFrom: integrations.syncResumeFrom,
      lastError: integrations.lastError,
      mirroredCount: sql<number>`(
        select CAST(count(*) AS INTEGER) from work_items where work_items.connection_id = integrations.id
      )`,
    })
    .from(integrations)
    .where(eq(integrations.organizationId, orgId))
    .orderBy(integrations.name)

  return rows.map(({ tokenEncrypted, syncResumeFrom, ...r }) => ({
    ...r,
    config: (r.config ?? {}) as Record<string, unknown>,
    credential: tokenEncrypted
      ? ('stored' as const)
      : r.authRef
        ? process.env[r.authRef]
          ? ('env_set' as const)
          : ('env_missing' as const)
        : ('none' as const),
    lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
    hasMoreToSync: syncResumeFrom !== null,
  }))
}

// ---------------------------------------------------------------------------
// Releases (releases-and-asset-history-spec.md, Phase B)
// ---------------------------------------------------------------------------

export type ReleaseAssetChip = {
  assetId: string
  assetName: string
  assetType: AssetType
  version?: string
  notes?: string
}

export type ReleaseListRow = Release & {
  productName: string
  productSlug: string
  planCount: number
  assets: ReleaseAssetChip[]
  /** Derived through attached plans — the release-notes rollup in miniature. */
  workItemCounts: Partial<Record<WorkItemType, number>>
}

export type ReleasePlanRow = {
  planId: string
  title: string
  status: CodePlanStatus
  type: CodePlanType
  taskCount: number
  completedTaskCount: number
}

export type ReleaseWorkItemRow = {
  id: string
  title: string
  type: WorkItemType
  status: WorkItemStatus
  severity: WorkItemSeverity
  assetId?: string
}

export type ReleaseDetail = ReleaseListRow & {
  plans: ReleasePlanRow[]
  workItems: ReleaseWorkItemRow[]
  /** Per-asset PR chips rolled up from attached plans' code_plan_assets rows. */
  assetPrChips: Map<string, { branch?: string; prUrl?: string; prStatus: PlanAsset['prStatus'] }[]>
}

function releaseRow(r: typeof releases.$inferSelect): Release {
  return {
    id: r.id,
    productId: r.productId,
    name: r.name,
    description: r.description,
    status: r.status as ReleaseStatus,
    shippedAt: r.shippedAt?.toISOString(),
    tags: r.tags,
    creatorId: r.creatorId,
    createdById: r.createdById,
    createdByKind: r.createdByKind,
    updatedById: r.updatedById,
    updatedByKind: r.updatedByKind,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }
}

/** Asset chips + derived work-item counts for a set of releases, keyed by release id. */
async function releaseRollups(releaseIds: string[]) {
  const assetChips = new Map<string, ReleaseAssetChip[]>()
  const itemCounts = new Map<string, Partial<Record<WorkItemType, number>>>()
  const planCounts = new Map<string, number>()
  if (releaseIds.length === 0) return { assetChips, itemCounts, planCounts }

  const [chipRows, itemRows] = await Promise.all([
    db
      .select({
        releaseId: releaseAssets.releaseId,
        assetId: releaseAssets.assetId,
        assetName: assets.name,
        assetType: assets.type,
        version: releaseAssets.version,
        notes: releaseAssets.notes,
      })
      .from(releaseAssets)
      .innerJoin(assets, eq(releaseAssets.assetId, assets.id))
      .where(inArray(releaseAssets.releaseId, releaseIds))
      .orderBy(assets.name),
    db
      .select({
        releaseId: codePlans.releaseId,
        planId: codePlans.id,
        itemId: workItems.id,
        itemType: workItems.type,
      })
      .from(codePlans)
      .innerJoin(workItemCodePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
      .innerJoin(workItems, eq(workItemCodePlans.workItemId, workItems.id))
      .where(inArray(codePlans.releaseId, releaseIds)),
  ])

  const planRows = await db
    .select({ releaseId: codePlans.releaseId, id: codePlans.id })
    .from(codePlans)
    .where(inArray(codePlans.releaseId, releaseIds))

  for (const r of chipRows) {
    assetChips.set(r.releaseId, [
      ...(assetChips.get(r.releaseId) ?? []),
      {
        assetId: r.assetId,
        assetName: r.assetName,
        assetType: r.assetType,
        version: r.version ?? undefined,
        notes: r.notes ?? undefined,
      },
    ])
  }
  // One work item linked to two plans in the same release counts once.
  const seen = new Set<string>()
  for (const r of itemRows) {
    if (!r.releaseId) continue
    const key = `${r.releaseId}:${r.itemId}`
    if (seen.has(key)) continue
    seen.add(key)
    const counts = itemCounts.get(r.releaseId) ?? {}
    counts[r.itemType] = (counts[r.itemType] ?? 0) + 1
    itemCounts.set(r.releaseId, counts)
  }
  for (const r of planRows) {
    if (!r.releaseId) continue
    planCounts.set(r.releaseId, (planCounts.get(r.releaseId) ?? 0) + 1)
  }
  return { assetChips, itemCounts, planCounts }
}

export async function getReleases(
  userId: string,
  filters: { productId?: string; status?: ReleaseStatus } = {},
): Promise<ReleaseListRow[]> {
  const conditions = [await productAccessWhere(userId)]
  if (filters.productId) conditions.push(eq(releases.productId, filters.productId))
  if (filters.status) conditions.push(eq(releases.status, filters.status))

  const rows = await db
    .select({ release: releases, productName: products.name, productSlug: products.slug })
    .from(releases)
    .innerJoin(products, eq(releases.productId, products.id))
    .where(and(...conditions))
    .orderBy(desc(releases.updatedAt))

  const { assetChips, itemCounts, planCounts } = await releaseRollups(rows.map((r) => r.release.id))

  return rows.map((r) => ({
    ...releaseRow(r.release),
    productName: r.productName,
    productSlug: r.productSlug,
    planCount: planCounts.get(r.release.id) ?? 0,
    assets: assetChips.get(r.release.id) ?? [],
    workItemCounts: itemCounts.get(r.release.id) ?? {},
  }))
}

export async function getRelease(id: string, userId: string): Promise<ReleaseDetail | null> {
  const [row] = await db
    .select({ release: releases, productName: products.name, productSlug: products.slug })
    .from(releases)
    .innerJoin(products, eq(releases.productId, products.id))
    .where(and(eq(releases.id, id), await productAccessWhere(userId, { includeArchived: true })))

  if (!row) return null

  const [{ assetChips, itemCounts, planCounts }, planRows, prChipRows] = await Promise.all([
    releaseRollups([id]),
    db
      .select({
        planId: codePlans.id,
        title: codePlans.title,
        status: codePlans.status,
        type: codePlans.type,
        ...planTaskCounts,
      })
      .from(codePlans)
      .where(eq(codePlans.releaseId, id))
      .orderBy(desc(codePlans.updatedAt)),
    db
      .select({
        assetId: codePlanAssets.assetId,
        branch: codePlanAssets.branch,
        prUrl: codePlanAssets.prUrl,
        prStatus: codePlanAssets.prStatus,
      })
      .from(codePlanAssets)
      .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
      .where(eq(codePlans.releaseId, id)),
  ])

  const itemRows = await db
    .select({
      id: workItems.id,
      title: workItems.title,
      type: workItems.type,
      status: workItems.status,
      severity: workItems.severity,
      assetId: workItems.assetId,
    })
    .from(workItems)
    .innerJoin(workItemCodePlans, eq(workItemCodePlans.workItemId, workItems.id))
    .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
    .where(eq(codePlans.releaseId, id))

  const assetPrChips = new Map<string, { branch?: string; prUrl?: string; prStatus: PlanAsset['prStatus'] }[]>()
  for (const r of prChipRows) {
    assetPrChips.set(r.assetId, [
      ...(assetPrChips.get(r.assetId) ?? []),
      { branch: r.branch ?? undefined, prUrl: r.prUrl ?? undefined, prStatus: r.prStatus },
    ])
  }

  const seenItems = new Set<string>()
  const items: ReleaseWorkItemRow[] = []
  for (const r of itemRows) {
    if (seenItems.has(r.id)) continue
    seenItems.add(r.id)
    items.push({ ...r, assetId: r.assetId ?? undefined })
  }

  return {
    ...releaseRow(row.release),
    productName: row.productName,
    productSlug: row.productSlug,
    planCount: planCounts.get(id) ?? 0,
    assets: assetChips.get(id) ?? [],
    workItemCounts: itemCounts.get(id) ?? {},
    plans: planRows,
    workItems: items,
    assetPrChips,
  }
}

/** Assets targeted by the release's attached plans but not yet on the release. */
export async function getSuggestedReleaseAssets(releaseId: string): Promise<ReleaseAssetChip[]> {
  const rows = await db
    .select({ assetId: codePlanAssets.assetId, assetName: assets.name, assetType: assets.type })
    .from(codePlanAssets)
    .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
    .innerJoin(assets, eq(codePlanAssets.assetId, assets.id))
    .where(and(eq(codePlans.releaseId, releaseId), isNull(assets.archivedAt)))
  const existing = await db
    .select({ assetId: releaseAssets.assetId })
    .from(releaseAssets)
    .where(eq(releaseAssets.releaseId, releaseId))
  const have = new Set(existing.map((r) => r.assetId))
  const out: ReleaseAssetChip[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    if (have.has(r.assetId) || seen.has(r.assetId)) continue
    seen.add(r.assetId)
    out.push({ assetId: r.assetId, assetName: r.assetName, assetType: r.assetType })
  }
  return out
}

// ---------------------------------------------------------------------------
// Asset record (asset-record-spec.md, Phase A)
// ---------------------------------------------------------------------------

export type AssetCapability = {
  id: string
  title: string
  description: string
  area?: string
  status: 'active' | 'removed'
  source: 'graduated' | 'reconciled'
  /** Everything that built this capability, oldest first. */
  deliveries: CapabilityDelivery[]
  /** sourceSpec* and origin* describe the delivery that introduced it. */
  sourceSpecId?: string
  sourceSpecVersion?: number
  originSummary: string
  originWorkItemId?: string
  originCodePlanId?: string
  originReleaseId?: string
  /** When a check against the code last confirmed it, and the commit read. */
  verifiedAt?: string
  verifiedCommit?: string
  /** Edited, or improved by a delivery, after that check. Worth checking again. */
  changedSinceCheck?: boolean
  /** Goes up when its text or status changes. Send it back when proposing a change. */
  revision: number
  removedAt?: string
  createdAt: string
}

export type GraduationCandidate = {
  workItemId: string
  title: string
  area?: string
  type: WorkItemType
  resolvedAt: string
}

export type AssetRecord = {
  /** Spec intent is separate from delivered capability claims. null means no delivery confirmed. */
  activeSpecs: { specId: string; specTitle: string; specType: string; area: string | null;
    currentVersion: number; status: string
    /** The newest version a delivery on this asset names. Null means none recorded one, even if deliveryState is delivered. */
    deliveredThroughVersion: number | null
    /** Where the work stands across every plan that creates or revises the spec, as in the review queue. */
    deliveryState: DeliveryState }[]
  capabilities: AssetCapability[]
  /** Derived: the asset's open bug/ux items. */
  knownIssues: ReleaseWorkItemRow[]
  /** Derived: the asset's open tech_debt items. */
  debt: ReleaseWorkItemRow[]
  /** Resolved feature/enhancement items on this asset with no record decision and no pending proposal. */
  candidates: GraduationCandidate[]
  /** Changes to this record waiting for a person to decide. */
  pendingProposalCount: number
  /** The latest pattern decision per patternId, from design notes that carry one. */
  patterns: AssetPatternDecision[]
}

export type AssetPatternDecision = {
  patternId: string
  patternName: string
  sourceUrl?: string
  decision: 'adopted' | 'rejected' | 'considered'
  reason: string
  specId?: string
  specVersion?: number
  noteId: string
  decidedAt: string
}

/** The asset's current-state record: capability claims plus derived registers. */
export async function getAssetRecord(assetId: string, userId: string): Promise<AssetRecord | null> {
  const asset = await db.query.assets.findFirst({ where: eq(assets.id, assetId) })
  if (!asset) return null
  const product = await db.query.products.findFirst({
    where: and(eq(products.id, asset.productId), await productAccessWhere(userId, { includeArchived: true })),
  })
  if (!product) return null

  const [capRows, itemRows, patternRows] = await Promise.all([
    db.query.assetCapabilities.findMany({
      where: eq(assetCapabilities.assetId, assetId),
      orderBy: desc(assetCapabilities.createdAt),
    }),
    db
      .select({
        id: workItems.id,
        title: workItems.title,
        type: workItems.type,
        status: workItems.status,
        severity: workItems.severity,
        assetId: workItems.assetId,
        area: workItems.area,
        updatedAt: workItems.updatedAt,
      })
      .from(workItems)
      .where(eq(workItems.assetId, assetId)),
    db
      .select({ id: assetDesignLog.id, pattern: assetDesignLog.pattern, createdAt: assetDesignLog.createdAt })
      .from(assetDesignLog)
      .where(and(eq(assetDesignLog.assetId, assetId), isNotNull(assetDesignLog.pattern)))
      .orderBy(desc(assetDesignLog.createdAt)),
  ])

  // The latest decision per patternId wins; the full trail stays in asset history.
  const seenPatterns = new Set<string>()
  const patterns: AssetPatternDecision[] = []
  for (const row of patternRows) {
    const p = row.pattern
    if (!p || seenPatterns.has(p.patternId)) continue
    seenPatterns.add(p.patternId)
    patterns.push({
      patternId: p.patternId, patternName: p.patternName, ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
      decision: p.decision, reason: p.reason,
      ...(p.specId ? { specId: p.specId } : {}), ...(p.specVersion ? { specVersion: p.specVersion } : {}),
      noteId: row.id, decidedAt: row.createdAt.toISOString(),
    })
  }

  const linkedSpecs = await getAssetSpecs(assetId, userId)
  const [deliveries, specStates] = await Promise.all([
    deliveriesOf(capRows.map((c) => c.id)),
    specDeliveries(linkedSpecs.map((s) => s.id), assetId),
  ])
  const delivered = itemRows.filter((r) => (r.type === 'feature' || r.type === 'enhancement') && r.status === 'resolved')
  const [decided, proposed, [pending]] = await Promise.all([
    decidedWorkItems(delivered.map((r) => r.id)),
    pendingProposalFor(delivered.map((r) => r.id)),
    db.select({ n: count() }).from(recordProposals).where(and(eq(recordProposals.assetId, assetId), eq(recordProposals.status, 'pending'))),
  ])
  const openStatuses = ['open', 'planned', 'in_progress']
  const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }

  const toRow = (r: (typeof itemRows)[number]): ReleaseWorkItemRow => ({
    id: r.id, title: r.title, type: r.type, status: r.status, severity: r.severity,
    assetId: r.assetId ?? undefined,
  })

  return {
    activeSpecs: linkedSpecs.filter((s) => s.status === 'active' || s.status === 'draft').map((s) => {
      const { deliveryState, pinnedVersion } = specStates.get(s.id)!
      return { specId: s.id, specTitle: s.title, specType: s.specType, area: s.area, status: s.status,
        currentVersion: s.version, deliveredThroughVersion: pinnedVersion, deliveryState }
    }),
    capabilities: capRows.map((c) => {
      const built = deliveries.get(c.id)!
      const introduced = built.find((d) => d.kind === 'introduced')
      return {
        id: c.id,
        title: c.title,
        description: c.description,
        area: c.area ?? undefined,
        status: c.status as 'active' | 'removed',
        source: c.source as 'graduated' | 'reconciled',
        deliveries: built,
        originSummary: introduced?.originSummary ?? '',
        sourceSpecId: introduced?.specId,
        sourceSpecVersion: introduced?.specVersion,
        originWorkItemId: introduced?.workItemId,
        originCodePlanId: introduced?.codePlanId,
        originReleaseId: introduced?.releaseId,
        verifiedAt: c.verifiedAt?.toISOString(),
        verifiedCommit: c.verifiedCommit ?? undefined,
        changedSinceCheck: changedSinceCheck(c) || undefined,
        revision: c.revision,
        removedAt: c.removedAt?.toISOString(),
        createdAt: c.createdAt.toISOString(),
      }
    }),
    knownIssues: itemRows
      .filter((r) => (r.type === 'bug' || r.type === 'ux') && openStatuses.includes(r.status))
      .sort((a, b) => severityRank[a.severity] - severityRank[b.severity])
      .map(toRow),
    debt: itemRows
      .filter((r) => r.type === 'tech_debt' && openStatuses.includes(r.status))
      .sort((a, b) => severityRank[a.severity] - severityRank[b.severity])
      .map(toRow),
    pendingProposalCount: Number(pending.n),
    candidates: delivered
      .filter((r) => !decided.has(r.id) && !proposed.has(r.id))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((r) => ({ workItemId: r.id, title: r.title, area: r.area ?? undefined, type: r.type, resolvedAt: r.updatedAt.toISOString() })),
    patterns,
  }
}

// ---------------------------------------------------------------------------
// Asset inventory (the /assets Atlas view)
// ---------------------------------------------------------------------------

export type AssetInventoryRow = {
  id: string
  name: string
  type: AssetType
  health: string
  productId: string
  productName: string
  productSlug: string
  tags: string[]
  /** Explicit layer if set (layers-and-boundaries-spec §3). */
  layer?: string
  /** Explicit layer, or the display-time default from asset type. */
  effectiveLayer: string
  /** Manual override if set, else severity-weighted from open tech debt. */
  effectiveDebtScore: number
  debtIsManual: boolean
  openDebtCount: number
  /** All open work items on the asset, tech debt included. */
  openItemCount: number
  activePlanCount: number
  capabilityCount: number
  currentVersion?: string
  lastShippedAt?: string
  owners: AssetOwner[]
}

export type AssetInventory = {
  assets: AssetInventoryRow[]
  /** Dependency edges where both endpoints are in `assets`. */
  edges: DependencyEdge[]
}

/**
 * Everything the Assets view needs in one shape: each visible asset with its
 * delivery/debt/activity stats, plus the dependency edges among them (the
 * system map). Optionally scoped to one product — edges crossing out of the
 * scope are dropped so the map always matches the node set.
 */
export async function getAssetInventory(
  userId: string,
  filters: { productId?: string } = {},
): Promise<AssetInventory> {
  const productFilter = await productAccessWhere(userId)
  const visibleProducts = await db
    .select({ id: products.id, name: products.name, slug: products.slug })
    .from(products)
    .where(filters.productId ? and(productFilter, eq(products.id, filters.productId)) : productFilter)
  if (visibleProducts.length === 0) return { assets: [], edges: [] }
  const productById = new Map(visibleProducts.map((p) => [p.id, p]))
  const productIds = visibleProducts.map((p) => p.id)

  const assetRows = await db.query.assets.findMany({
    where: and(inArray(assets.productId, productIds), isNull(assets.archivedAt)),
    orderBy: assets.name,
  })
  const assetIds = assetRows.map((a) => a.id)
  if (assetIds.length === 0) return { assets: [], edges: [] }

  const [owners, openItems, activePlans, capabilities, stamps, edgeRows] = await Promise.all([
    ownersByAsset(assetIds),
    db
      .select({ assetId: workItems.assetId, type: workItems.type, severity: workItems.severity })
      .from(workItems)
      .where(
        and(
          inArray(workItems.assetId, assetIds),
          inArray(workItems.status, ['open', 'planned', 'in_progress']),
        ),
      ),
    db
      .select({ assetId: codePlanAssets.assetId, count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(codePlanAssets)
      .innerJoin(codePlans, eq(codePlanAssets.codePlanId, codePlans.id))
      .where(and(inArray(codePlanAssets.assetId, assetIds), eq(codePlans.status, 'active')))
      .groupBy(codePlanAssets.assetId),
    db
      .select({ assetId: assetCapabilities.assetId, count: sql<number>`CAST(count(*) AS INTEGER)` })
      .from(assetCapabilities)
      .where(and(inArray(assetCapabilities.assetId, assetIds), eq(assetCapabilities.status, 'active')))
      .groupBy(assetCapabilities.assetId),
    db
      .select({
        assetId: releaseAssets.assetId,
        version: releaseAssets.version,
        shippedAt: releases.shippedAt,
      })
      .from(releaseAssets)
      .innerJoin(releases, eq(releaseAssets.releaseId, releases.id))
      .where(and(inArray(releaseAssets.assetId, assetIds), eq(releases.status, 'shipped')))
      .orderBy(desc(releases.shippedAt)),
    db
      .select({
        id: assetDependencies.id,
        sourceAssetId: assetDependencies.sourceAssetId,
        sourceAssetName: assets.name,
        targetAssetId: assetDependencies.targetAssetId,
        targetAssetName: sql<string>`(select name from assets a2 where a2.id = ${assetDependencies.targetAssetId})`,
        dependencyType: assetDependencies.dependencyType,
        description: assetDependencies.description,
      })
      .from(assetDependencies)
      .innerJoin(assets, eq(assetDependencies.sourceAssetId, assets.id))
      .where(inArray(assetDependencies.sourceAssetId, assetIds)),
  ])

  const DEBT_WEIGHT: Record<string, number> = { low: 3, medium: 8, high: 15, critical: 25 }
  const openByAsset = new Map<string, { total: number; debt: number; debtScore: number }>()
  for (const r of openItems) {
    if (!r.assetId) continue
    const cur = openByAsset.get(r.assetId) ?? { total: 0, debt: 0, debtScore: 0 }
    cur.total += 1
    if (r.type === 'tech_debt') {
      cur.debt += 1
      cur.debtScore = Math.min(100, cur.debtScore + (DEBT_WEIGHT[r.severity] ?? 8))
    }
    openByAsset.set(r.assetId, cur)
  }
  const planCountByAsset = new Map(activePlans.map((r) => [r.assetId, r.count]))
  const capCountByAsset = new Map(capabilities.map((r) => [r.assetId, r.count]))
  // stamps are ordered newest-shipped first — the first row per asset wins.
  const latestStamp = new Map<string, { version?: string; shippedAt?: string }>()
  for (const s of stamps) {
    if (latestStamp.has(s.assetId)) continue
    latestStamp.set(s.assetId, {
      version: s.version ?? undefined,
      shippedAt: s.shippedAt?.toISOString(),
    })
  }

  const idSet = new Set(assetIds)
  return {
    assets: assetRows.map((a) => {
      const open = openByAsset.get(a.id)
      const product = productById.get(a.productId)!
      return {
        id: a.id,
        name: a.name,
        type: a.type,
        health: a.health,
        productId: a.productId,
        productName: product.name,
        productSlug: product.slug,
        tags: a.tags,
        layer: a.layer ?? undefined,
        effectiveLayer: effectiveLayer(a.type, a.layer),
        effectiveDebtScore: a.techDebtScore ?? open?.debtScore ?? 0,
        debtIsManual: a.techDebtScore != null,
        openDebtCount: open?.debt ?? 0,
        openItemCount: open?.total ?? 0,
        activePlanCount: planCountByAsset.get(a.id) ?? 0,
        capabilityCount: capCountByAsset.get(a.id) ?? 0,
        currentVersion: latestStamp.get(a.id)?.version,
        lastShippedAt: latestStamp.get(a.id)?.shippedAt,
        owners: owners.get(a.id) ?? [],
      }
    }),
    edges: edgeRows.filter((e) => idSet.has(e.targetAssetId)),
  }
}
