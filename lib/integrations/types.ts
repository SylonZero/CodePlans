import type { WorkItemStatus, WorkItemType } from '@/lib/types'

/**
 * A provider-agnostic snapshot of one external tracker item, produced by a
 * connector. The sync engine maps it onto a mirrored work item.
 */
export type ExternalItem = {
  externalId: string
  externalKey?: string
  externalUrl: string
  title: string
  description: string
  /** Raw provider state (e.g. GitHub "open"/"closed", a Jira status name). */
  state: string
  labels: string[]
  assigneeEmail?: string
  assigneeName?: string
  updatedAt: string // ISO
}

/** What one incremental read returned. */
export type ItemBatch = {
  items: ExternalItem[]
  /** Set when the read stopped at its limit: read again from here for the rest. */
  resumeFrom?: Date
}

export type ConnectorAuth = {
  /** Secret resolved from the env var named by the integration's authRef. */
  token: string
}

export type JiraSource = { cloudId: string; projectId: string }

/**
 * Per-connection configuration, stored in integrations.config (jsonb).
 * Each connection binds one bounded external scope to one CodePlans product.
 */
export type IntegrationConfig = {
  /** Provider-specific scope: GitHub "owner/repo", GitLab "group/project". */
  repo?: string
  /** Provider host override for self-hosted instances (e.g. GitLab). */
  baseUrl?: string
  /** Verified Jira Cloud and project IDs that identify the scope of lastSyncAt. */
  jiraSource?: JiraSource
  /** Target product mirrored items are created under. */
  productId?: string
  /** Raw provider state → canonical status. Merged over the connector default. */
  statusMap?: Record<string, WorkItemStatus>
  /** Label → work item type. Merged over the connector default. */
  typeLabelMap?: Record<string, WorkItemType>
}

/** An epic-like grouping on the provider side (GitHub/GitLab: a milestone). */
export type ExternalScope = {
  id: string
  title: string
  state: string
  url?: string
}

export type ExternalPrStatus = 'draft' | 'open' | 'merged' | 'closed'

/**
 * The pluggable connector interface (mirrors the DB_PROVIDER
 * pattern). Providers implement pull-only sync; write-back is a later phase
 * of narrow explicit actions, never field-level two-way sync.
 */
export interface Connector {
  provider: string
  /** Default mapping of raw provider states onto canonical statuses. */
  defaultStatusMap: Record<string, WorkItemStatus>
  /** Incremental pull of items in the connection's scope. */
  listItems(auth: ConnectorAuth, config: IntegrationConfig, since?: Date): Promise<ItemBatch>
  /**
   * Every item id currently in the connection's scope, used to mark mirrored
   * items deleted (or moved out of scope) upstream. Return null when the
   * listing can't be complete (e.g. a pagination cap): absence is then not
   * evidence of deletion and the check is skipped.
   */
  listAllIds?(auth: ConnectorAuth, config: IntegrationConfig): Promise<Set<string> | null>
  /** Epic-like scopes a plan can be linked to (GitHub: milestones). */
  listScopes?(auth: ConnectorAuth, config: IntegrationConfig): Promise<ExternalScope[]>
  /** Items inside one scope — mirrored as a linked plan's tasks. */
  listScopeItems?(
    auth: ConnectorAuth,
    config: IntegrationConfig,
    scopeId: string,
  ): Promise<ExternalItem[]>
  /** Current status of one pull/merge request — used for PR auto-linking. */
  fetchPullRequest?(
    auth: ConnectorAuth,
    config: IntegrationConfig,
    prNumber: string,
  ): Promise<ExternalPrStatus | null>
  /**
   * If the URL is a pull/merge request in this connection's scope, return its
   * number/iid; otherwise null. Owns provider URL shapes so the sync engine
   * stays provider-neutral.
   */
  matchPrUrl?(config: IntegrationConfig, url: string): string | null
  /** Fetch a raw file from the connection's repo (for rendering linked specs). */
  fetchFile?(auth: ConnectorAuth, config: IntegrationConfig, path: string, ref?: string): Promise<string | null>
  /**
   * Write-back (narrow, explicit): post a comment on one external item.
   * The only write CodePlans ever performs against a provider.
   */
  postComment?(auth: ConnectorAuth, config: IntegrationConfig, externalId: string, body: string): Promise<void>
}

export type SyncResult = {
  created: number
  updated: number
  unchanged: number
  tasksCreated: number
  tasksUpdated: number
  prsUpdated: number
  /** Items marked deleted / restored by the daily reconcile (absent when it didn't run). */
  markedDeleted?: number
  restored?: number
  /** The run stopped at its limit; the next one continues from here. */
  resumeFrom?: Date
  error?: string
}
