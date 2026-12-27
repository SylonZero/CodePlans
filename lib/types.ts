// Codeplans.ai - Type Definitions

export type UserRole = 'owner' | 'admin' | 'editor' | 'viewer'
export type AssetType = 'app' | 'service' | 'library' | 'datastore' | 'platform'
export type CodePlanStatus = 'draft' | 'active' | 'completed' | 'cancelled'
export type CodePlanType = 'refactor' | 'feature' | 'improvement' | 'bugfix'
export type TaskStatus = 'not_started' | 'in_progress' | 'done'
export type WorkItemType = 'feature' | 'bug' | 'enhancement' | 'ux' | 'tech_debt'
export type WorkItemStatus = 'open' | 'planned' | 'in_progress' | 'resolved' | 'wont_do'
export type WorkItemSeverity = 'low' | 'medium' | 'high' | 'critical'
export type ItemSource = 'native' | 'github' | 'gitlab' | 'jira' | 'asana' | 'linear'

/** Who created/last-edited a record. Null means unattributed (predates the
 * attribution columns, or the mutation didn't have an actor). */
export interface Attribution {
  createdById: string | null
  createdByKind: string | null
  updatedById: string | null
  updatedByKind: string | null
}

export interface User {
  id: string
  email: string
  name: string
  avatarUrl?: string
  role: UserRole
  organizationId?: string
  createdAt: string
}

export interface Organization {
  id: string
  name: string
  slug: string
  ownerId: string
  memberCount: number
  createdAt: string
}

export interface TeamMember {
  id: string
  userId: string
  organizationId: string
  role: UserRole
  user: User
  joinedAt: string
}

export interface Product {
  id: string
  name: string
  slug: string
  description: string
  tags: string[]
  organizationId?: string
  creatorId: string
  assetCount: number
  activePlanCount: number
  createdAt: string
  /** Soft-delete tombstone — null means active. See lib/db/authz.ts canDeleteProduct. */
  archivedAt?: string | null
  archivedById?: string | null
  archivedByKind?: string | null
  /** Total (not just active) plans, releases, work items, and specs — for the archive confirmation's blast-radius disclosure. */
  planCount?: number
  releaseCount?: number
  workItemCount?: number
  specCount?: number
}

/** Declared owner of an asset (like a code owner) — routing and visibility, not an ACL. */
export interface AssetOwner {
  id: string
  name: string
  avatarUrl?: string
}

export interface Asset extends Attribution {
  id: string
  productId: string
  name: string
  type: AssetType
  description: string
  tags: string[]
  health: 'healthy' | 'warning' | 'critical'
  /** Manually set score (override). When unset, derivedTechDebtScore applies. */
  techDebtScore?: number
  /** Score derived from open tech-debt work items (severity-weighted, 0–100). */
  derivedTechDebtScore?: number
  /** Open tech-debt work items targeting this asset. */
  openDebtCount?: number
  owners?: AssetOwner[]
  /** Freeform ideation/notes doc (markdown). */
  notes?: string
  /** Where the asset sits inside its product (layers-and-boundaries-spec §3). */
  layer?: string
  repositoryUrl?: string
  repoPath?: string
  documentationUrl?: string
  dependencies: string[]
  createdAt: string
  /** Soft-delete tombstone — null means active. See lib/db/authz.ts canDeleteAsset. */
  archivedAt?: string | null
  archivedById?: string | null
  archivedByKind?: string | null
}

/**
 * Conventional layer taxonomy, in dependency-flow order (edge → shared).
 * `layer` is free text — this is the promoted vocabulary, not an enum.
 */
export const LAYER_TAXONOMY = ['edge', 'frontend', 'backend', 'domain', 'data', 'infra', 'shared'] as const

/** Display-time layer default by asset type — never written to rows. */
export const DEFAULT_LAYER_BY_TYPE: Record<AssetType, string> = {
  app: 'frontend',
  service: 'backend',
  datastore: 'data',
  platform: 'infra',
  library: 'shared',
}

/** Explicit layer wins; otherwise the type default. */
export function effectiveLayer(type: AssetType, layer?: string | null): string {
  return layer?.trim() || DEFAULT_LAYER_BY_TYPE[type]
}

export type PrStatus = 'none' | 'draft' | 'open' | 'merged' | 'closed'
export type ReleaseStatus = 'planned' | 'in_progress' | 'shipped' | 'abandoned'

/** A release's per-asset row: the version this release stamps on the asset. */
export interface ReleaseAssetRow {
  id: string
  assetId: string
  assetName: string
  assetType: AssetType
  version?: string
  notes?: string
}

/** Delivery grouping above code plans: what ships together. */
export interface Release extends Attribution {
  id: string
  productId: string
  name: string
  description: string
  status: ReleaseStatus
  shippedAt?: string
  tags: string[]
  creatorId: string
  createdAt: string
  updatedAt: string
}

/** A code plan's per-asset row: the slice of the plan delivered in one repo/PR. */
export interface PlanAsset {
  id: string
  assetId: string
  assetName: string
  branch?: string
  prUrl?: string
  prStatus: PrStatus
  notes?: string
}

export interface CodePlan extends Attribution {
  id: string
  title: string
  description: string
  productId: string
  type: CodePlanType
  status: CodePlanStatus
  /** Moves when scope, linked specs or the description change; plan reviews pin to it. */
  revision: number
  ownerId?: string
  specUrl?: string
  releaseId?: string
  /** Set on plan lists (getCodePlans): the attached release, and why an unfinished plan looks finished. */
  releaseName?: string
  releaseStatus?: ReleaseStatus
  stale?: 'all_tasks_done' | 'release_shipped'
  source?: ItemSource
  connectionId?: string
  externalKey?: string
  externalUrl?: string
  tags: string[]
  targetAssetIds: string[]
  startDate?: string
  endDate?: string
  deadline?: string
  progress: number
  taskCount: number
  completedTaskCount: number
  /** Open linked work items without any tasks yet. */
  unplannedWorkItemCount: number
  creatorId: string
  assigneeIds: string[]
  createdAt: string
  updatedAt: string
}

export interface Task extends Attribution {
  id: string
  /** The owner: a task belongs to a code plan or a work item, never both. */
  codePlanId: string | null
  workItemId: string | null
  /** Set when a work item owns the task. */
  workItemTitle?: string
  assetId?: string
  title: string
  description: string
  status: TaskStatus
  source?: ItemSource
  externalKey?: string
  externalUrl?: string
  tags: string[]
  assigneeId?: string
  percentComplete?: number
  startDate?: string
  endDate?: string
  estimatedEffort?: number // hours
  actualEffort?: number
  priority: 'low' | 'medium' | 'high' | 'critical'
  createdAt: string
  updatedAt: string
}

/**
 * The demand side of CodePlans: a feature, bug, enhancement, UX issue, or
 * tech-debt item. Native by default; when source ≠ native it mirrors an item
 * in an external tracker and its mirrored fields are read-only here.
 */
export interface WorkItem extends Attribution {
  id: string
  productId: string
  assetId?: string
  area?: string
  parentId?: string
  type: WorkItemType
  title: string
  description: string
  status: WorkItemStatus
  severity: WorkItemSeverity
  ownerId?: string
  specUrl?: string
  tags: string[]
  reporterId?: string
  source: ItemSource
  externalKey?: string
  externalUrl?: string
  /** Mirrored item no longer exists (or left the connection's scope) upstream. */
  externalDeleted?: boolean
  /** External intake (lib/db/intake.ts): internal items have no triage state. */
  origin: 'internal' | 'external'
  triageState?: 'untriaged' | 'accepted' | 'declined' | 'needs_info'
  declineReason?: string
  triageNote?: string
  triagedAt?: string
  triagedByKind?: string
  triagedByName?: string
  /** Upstream state and author as last imported (e.g. "open"/"closed", "@reporter"). */
  externalState?: string
  externalAuthor?: string
  createdAt: string
  updatedAt: string
}

export interface DashboardStats {
  totalProducts: number
  totalAssets: number
  activePlans: number
  completedPlans: number
  totalTasks: number
  completedTasks: number
  tasksThisWeek: number
  velocity: number // tasks per week
}

export interface ActivityItem {
  id: string
  type:
    | 'plan_created'
    | 'plan_activated'
    | 'plan_completed'
    | 'plan_updated'
    | 'task_created'
    | 'task_completed'
    | 'asset_added'
    | 'member_joined'
    | 'item_created'
    | 'item_resolved'
    | 'item_linked'
    | 'item_updated'
    | 'spec_updated'
  title: string
  description: string
  userId: string
  userName: string
  timestamp: string
}
