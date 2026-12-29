import { db } from '@/lib/db'
import { productIdFor } from '@/lib/db/authz'
import { editedBy } from '@/lib/db/attribution'
import { assertIntegrationScopeCanChange, hasIntegrationScopeDependents, jiraSyncSnapshot, type IntegrationRow } from '@/lib/db/integration-scope'
import { integrations, workItems, codePlans, codePlanAssets, tasks, syncLog } from '@/lib/db/schema'
import { eq, and, exists, isNotNull, isNull, inArray, sql, type SQL } from 'drizzle-orm'
import type { WorkItemStatus, TaskStatus } from '@/lib/types'
import type { Connector, ExternalItem, IntegrationConfig, SyncResult } from './types'
import { getConnector } from './registry'
import { resolveJiraSource, sameJiraSource } from './jira'
import { resolveConnectionToken } from './secrets'
import { DEFAULT_TYPE_LABEL_MAP, inferType } from './type-labels'

function mapStatus(
  state: string,
  statusMap: Record<string, WorkItemStatus>,
): WorkItemStatus {
  return statusMap[state] ?? 'open'
}

/**
 * The provider-side scope an item came from ("owner/repo", a Jira project
 * key, ...), recorded on every mirrored row. GitHub and GitLab ids are issue
 * numbers, unique only within one repo, so the row has to say which repo.
 */
export function scopeLabel(config: IntegrationConfig): string | null {
  if (!config.repo) return null
  return config.baseUrl ? `${config.baseUrl.replace(/\/$/, '')}/${config.repo}` : config.repo
}

/** How often the deleted-upstream check runs per connection. */
const RECONCILE_EVERY_MS = 24 * 60 * 60 * 1000

function emptyResult(error?: string): SyncResult {
  return { created: 0, updated: 0, unchanged: 0, tasksCreated: 0, tasksUpdated: 0, prsUpdated: 0, error }
}

// Issue trackers give no in-progress signal, so mirrored tasks are binary.
// Keyed by raw provider state (GitHub: open/closed, GitLab: opened/closed).
const TASK_STATUS_MAP: Record<string, TaskStatus> = {
  open: 'not_started',
  opened: 'not_started',
  closed: 'done',
}

type JiraSyncRun = {
  snapshot: IntegrationRow
  sourceChanged: boolean
  token: string | undefined
}

/**
 * Core sync pass: pull items from the connector and upsert mirrored work
 * items. Mirrored fields (title, description, status, tags, external*) are
 * overwritten from the provider — the external system is the system of
 * record for them. Native annotation fields (assetId, area, severity,
 * plan links) are never touched. Idempotent via (connectionId, externalId).
 */
export async function runSync(
  integration: IntegrationRow,
  connector: Connector,
  jira?: JiraSyncRun,
): Promise<SyncResult> {
  const config = (integration.config ?? {}) as IntegrationConfig
  if (!config.productId) {
    return emptyResult('Connection has no target product configured')
  }

  const token = jira ? jira.token : resolveConnectionToken(integration)
  if (!token) {
    return emptyResult(
      'Auth token not found — paste a token on the connection or set its env var',
    )
  }

  // A run that stopped at its limit left a point to continue from.
  const since = integration.syncResumeFrom ?? integration.lastSyncAt ?? undefined
  const { items: externalItems, resumeFrom } = await connector.listItems({ token }, config, since)
  const syncConfig = { ...config, productId: config.productId }
  const logItem = (id: string, event: string, item: ExternalItem) => logSyncEvent(integration, id, event, item)
  const pendingEvents: Array<{ id: string; event: string; item: ExternalItem }> = []
  const workItemSync: Awaited<ReturnType<typeof syncWorkItems>> & { connection?: IntegrationRow } = jira
    ? await db.transaction(async (tx) => {
      // Serialize source edits with the upserts. An edit that happened while
      // reading Jira invalidates this run before it can attach any items.
      const [locked] = await tx.update(integrations)
        .set({ status: sql`${integrations.status}` })
        .where(jiraSyncSnapshot(jira.snapshot)).returning()
      if (!locked) throw new Error('The Jira connection changed during sync. Try again.')
      if (jira.sourceChanged) await assertIntegrationScopeCanChange(locked, tx)

      // Bind the source and its first mirrors atomically. Existing legacy
      // mirrors need historical IDs before a future edit can bypass the guard.
      const savedSource = (locked.config as IntegrationConfig).jiraSource
      const unboundAndEmpty = !savedSource && !(await hasIntegrationScopeDependents(locked.id, tx))
      let connection = locked
      if (config.jiraSource && (jira.sourceChanged || unboundAndEmpty)) {
        const [bound] = await tx.update(integrations).set({
          config,
          ...(jira.sourceChanged ? { lastSyncAt: null, lastReconciledAt: null } : {}),
        }).where(eq(integrations.id, locked.id)).returning()
        if (!bound) throw new Error('The Jira connection changed during sync. Try again.')
        connection = bound
      }
      const items = await syncWorkItems(tx, integration, connector, syncConfig, externalItems, (id, event, item) => {
        pendingEvents.push({ id, event, item })
      })
      return { ...items, connection }
    })
    : await syncWorkItems(db, integration, connector, syncConfig, externalItems, logItem)
  if (jira && workItemSync.connection) jira.snapshot = workItemSync.connection
  const { created, imported, updated, unchanged } = workItemSync
  for (const { id, event, item } of pendingEvents) await logItem(id, event, item)

  const snapshot = jira ? jiraSyncSnapshot(jira.snapshot) : undefined
  const reconciled = await reconcileDeleted(integration, connector, { token }, config, new Date(), snapshot)
  const taskStats = await syncPlanTasks(integration, connector, { token }, config, snapshot)
  const prsUpdated = await syncPrStatuses(integration, connector, { token }, config)

  if (imported.length) {
    const { notifySyncImports } = await import('@/lib/db/notification-rules')
    await notifySyncImports(integration, config.productId, imported)
  }

  return { created, updated, unchanged, ...taskStats, prsUpdated, ...reconciled, ...(resumeFrom ? { resumeFrom } : {}) }
}

async function syncWorkItems(
  database: Pick<typeof db, 'query' | 'update' | 'insert'>,
  integration: IntegrationRow,
  connector: Connector,
  config: IntegrationConfig & { productId: string },
  externalItems: ExternalItem[],
  logItem: (id: string, event: string, item: ExternalItem) => void | Promise<void>,
) {
  const { productId } = config
  const statusMap = { ...connector.defaultStatusMap, ...(config.statusMap ?? {}) }
  const typeLabelMap = { ...DEFAULT_TYPE_LABEL_MAP, ...(config.typeLabelMap ?? {}) }
  const scope = scopeLabel(config)

  let created = 0
  const imported: { id: string; title: string }[] = []
  let updated = 0
  let unchanged = 0

  for (const item of externalItems) {
    let existing = await database.query.workItems.findFirst({
      where: and(
        eq(workItems.connectionId, integration.id),
        eq(workItems.externalId, item.externalId),
      ),
    })
    // Reconnecting after a connection was deleted: its items lost their
    // connection_id (set null) but kept source and URL. Adopt them instead of
    // creating duplicates.
    let adopted = false
    if (!existing) {
      existing = await database.query.workItems.findFirst({
        where: and(
          isNull(workItems.connectionId),
          eq(workItems.source, integration.provider),
          eq(workItems.externalUrl, item.externalUrl),
          eq(workItems.productId, productId),
        ),
      })
      adopted = !!existing
    }

    const mirrored = {
      title: item.title,
      description: item.description,
      status: mapStatus(item.state, statusMap),
      tags: item.labels,
      externalKey: item.externalKey ?? null,
      externalUrl: item.externalUrl,
      externalData: {
        state: item.state,
        assigneeName: item.assigneeName ?? null,
        providerUpdatedAt: item.updatedAt,
        scope,
      },
      externalDeleted: false,
      syncedAt: new Date(),
    }

    if (existing) {
      const providerUpdatedAt = (existing.externalData as Record<string, unknown>)?.providerUpdatedAt
      if (!adopted && providerUpdatedAt === item.updatedAt && !existing.externalDeleted) {
        unchanged += 1
        continue
      }
      // Only mirrored fields — never assetId/area/severity/parent (native annotations).
      await database
        .update(workItems)
        .set({ ...mirrored, ...(adopted ? { connectionId: integration.id, externalId: item.externalId } : {}), ...editedBy(), updatedAt: new Date() })
        .where(eq(workItems.id, existing.id))
      updated += 1
      await logItem(existing.id, adopted ? 'relinked' : 'updated', item)
    } else {
      const [row] = await database
        .insert(workItems)
        .values({
          productId,
          type: inferType(item.labels, typeLabelMap),
          source: integration.provider,
          connectionId: integration.id,
          externalId: item.externalId,
          // Tracker issues arrive as reports awaiting the team's triage decision.
          origin: 'external',
          triageState: 'untriaged',
          ...mirrored,
        })
        .returning()
      created += 1
      imported.push({ id: row.id, title: row.title })
      await logItem(row.id, 'created', item)
    }
  }

  return { created, imported, updated, unchanged }
}

/**
 * Daily deleted-upstream check. Incremental syncs never see an item that was
 * deleted or moved out of scope (GitHub transfers, Jira moves), so once a day
 * we list every id in scope and flag mirrored work items that are missing
 * (external_deleted = true), or clear the flag on items that came back.
 * Skipped when the connector can't list completely, and when the listing is
 * empty although items exist (more likely lost access than a wiped repo).
 */
export async function reconcileDeleted(
  integration: IntegrationRow,
  connector: Connector,
  auth: { token: string },
  config: IntegrationConfig,
  now = new Date(),
  snapshot?: SQL,
): Promise<{ markedDeleted?: number; restored?: number }> {
  if (!connector.listAllIds) return {}
  const last = integration.lastReconciledAt
  if (last && now.getTime() - new Date(last).getTime() < RECONCILE_EVERY_MS) return {}

  // Keep the rows from this scope before fetching the upstream snapshot.
  // A scope edit during that request must not expose its new mirrors to this run.
  const rows = await db
    .select({ id: workItems.id, externalId: workItems.externalId, externalDeleted: workItems.externalDeleted, title: workItems.title, externalKey: workItems.externalKey })
    .from(workItems)
    .where(and(
      eq(workItems.connectionId, integration.id),
      isNotNull(workItems.externalId),
      snapshot ? exists(db.select({ id: integrations.id }).from(integrations).where(snapshot)) : undefined,
    ))

  let ids: Set<string> | null
  try {
    ids = await connector.listAllIds(auth, config)
  } catch (err) {
    console.error(`[sync] deleted-upstream check failed for ${integration.name}:`, err)
    return {}
  }
  if (!ids) {
    console.warn(`[sync] ${integration.name}: too many items to check for deletions; skipped`)
    return {}
  }

  if (ids.size === 0 && rows.length > 0) {
    console.warn(`[sync] ${integration.name}: provider listed no items but ${rows.length} are mirrored; not marking them deleted`)
    return {}
  }

  const gone = rows.filter((r) => !ids.has(r.externalId!) && !r.externalDeleted)
  const back = rows.filter((r) => ids.has(r.externalId!) && r.externalDeleted)
  if (gone.length) {
    await db.update(workItems).set({ externalDeleted: true, syncedAt: now, updatedAt: now }).where(inArray(workItems.id, gone.map((r) => r.id)))
  }
  if (back.length) {
    await db.update(workItems).set({ externalDeleted: false, syncedAt: now, updatedAt: now }).where(inArray(workItems.id, back.map((r) => r.id)))
  }
  for (const r of gone) await logSyncEvent(integration, r.id, 'external_deleted', { title: r.title, externalKey: r.externalKey ?? undefined })
  for (const r of back) await logSyncEvent(integration, r.id, 'external_restored', { title: r.title, externalKey: r.externalKey ?? undefined })
  await db.update(integrations).set({ lastReconciledAt: now }).where(snapshot ?? eq(integrations.id, integration.id))
  return { markedDeleted: gone.length, restored: back.length }
}

/**
 * Tier 2/3 of the task model: plans linked to an external scope (GitHub
 * milestone) mirror the scope's issues as tasks. Native tasks in the same
 * plan are untouched — mixed mode.
 */
async function syncPlanTasks(
  integration: IntegrationRow,
  connector: Connector,
  auth: { token: string },
  config: IntegrationConfig,
  snapshot?: SQL,
): Promise<{ tasksCreated: number; tasksUpdated: number }> {
  let tasksCreated = 0
  let tasksUpdated = 0
  if (!connector.listScopeItems) return { tasksCreated, tasksUpdated }

  const linkedPlans = await db
    .select({ id: codePlans.id, externalId: codePlans.externalId })
    .from(codePlans)
    .where(and(
      eq(codePlans.connectionId, integration.id),
      isNotNull(codePlans.externalId),
      snapshot ? exists(db.select({ id: integrations.id }).from(integrations).where(snapshot)) : undefined,
    ))

  for (const plan of linkedPlans) {
    const items = await connector.listScopeItems(auth, config, plan.externalId!)
    for (const item of items) {
      let existing = await db.query.tasks.findFirst({
        where: and(eq(tasks.connectionId, integration.id), eq(tasks.externalId, item.externalId)),
      })
      // Same reconnect case as work items, limited to this plan.
      let adopted = false
      if (!existing) {
        existing = await db.query.tasks.findFirst({
          where: and(
            isNull(tasks.connectionId),
            eq(tasks.codePlanId, plan.id),
            eq(tasks.source, integration.provider),
            eq(tasks.externalUrl, item.externalUrl),
          ),
        })
        adopted = !!existing
      }

      const mirrored = {
        title: item.title,
        description: item.description,
        status: TASK_STATUS_MAP[item.state] ?? 'not_started',
        tags: item.labels,
        externalKey: item.externalKey ?? null,
        externalUrl: item.externalUrl,
        externalData: {
          state: item.state,
          assigneeName: item.assigneeName ?? null,
          providerUpdatedAt: item.updatedAt,
          scope: scopeLabel(config),
        },
        syncedAt: new Date(),
      }

      if (existing) {
        const providerUpdatedAt = (existing.externalData as Record<string, unknown>)?.providerUpdatedAt
        if (!adopted && providerUpdatedAt === item.updatedAt) continue
        // Mirrored fields only — assignee/effort/asset/priority stay native.
        await db
          .update(tasks)
          .set({ ...mirrored, ...(adopted ? { connectionId: integration.id, externalId: item.externalId } : {}), updatedAt: new Date() })
          .where(eq(tasks.id, existing.id))
        tasksUpdated += 1
      } else {
        await db.insert(tasks).values({
          codePlanId: plan.id,
          source: integration.provider,
          connectionId: integration.id,
          externalId: item.externalId,
          ...mirrored,
        })
        tasksCreated += 1
      }
    }
  }
  return { tasksCreated, tasksUpdated }
}

/**
 * PR auto-linking: plan-asset rows whose prUrl points at this connection's
 * repo get their prStatus refreshed from the provider. URL shapes are owned
 * by the connector (matchPrUrl), keeping this engine provider-neutral.
 */
async function syncPrStatuses(
  integration: IntegrationRow,
  connector: Connector,
  auth: { token: string },
  config: IntegrationConfig,
): Promise<number> {
  if (!connector.fetchPullRequest || !connector.matchPrUrl) return 0

  const rows = await db
    .select({
      id: codePlanAssets.id,
      codePlanId: codePlanAssets.codePlanId,
      assetId: codePlanAssets.assetId,
      prUrl: codePlanAssets.prUrl,
      prStatus: codePlanAssets.prStatus,
    })
    .from(codePlanAssets)
    .where(isNotNull(codePlanAssets.prUrl))

  let updated = 0
  const statusCache = new Map<string, string | null>()
  for (const row of rows) {
    const prNumber = connector.matchPrUrl(config, row.prUrl!)
    if (!prNumber) continue

    if (!statusCache.has(prNumber)) {
      statusCache.set(prNumber, await connector.fetchPullRequest(auth, config, prNumber))
    }
    const status = statusCache.get(prNumber)
    if (!status || status === row.prStatus) continue

    await db
      .update(codePlanAssets)
      .set({ prStatus: status as 'draft' | 'open' | 'merged' | 'closed', updatedAt: new Date() })
      .where(eq(codePlanAssets.id, row.id))
    updated += 1
    try {
      await db.insert(syncLog).values({
        organizationId: integration.organizationId,
        connectionId: integration.id,
        entityType: 'code_plan',
        entityId: row.codePlanId,
        event: 'pr_status_changed',
        actorId: null,
        actorKind: 'connector',
        productId: await productIdFor({ codePlanId: row.codePlanId }),
        payload: { prUrl: row.prUrl, prStatus: status },
      })
    } catch (err) {
      console.error('[sync] log failed:', err)
    }
    if (status === 'merged') {
      const { notifyPrMerged } = await import('@/lib/db/notification-rules')
      await notifyPrMerged(row.codePlanId, row.assetId, row.prUrl!)
    }
  }
  return updated
}

async function logSyncEvent(integration: IntegrationRow, workItemId: string, event: string, item: Pick<ExternalItem, 'title' | 'externalKey'>) {
  try {
    await db.insert(syncLog).values({
      organizationId: integration.organizationId,
      connectionId: integration.id,
      entityType: 'work_item',
      entityId: workItemId,
      event,
      actorId: null, // the connection is the actor
      actorKind: 'connector',
      productId: await productIdFor({ workItemId }),
      payload: { title: item.title, externalKey: item.externalKey },
    })
  } catch (err) {
    console.error('[sync] log failed:', err)
  }
}

/** Load a connection, run its connector, and record the outcome on the row. */
export async function syncConnection(connectionId: string): Promise<SyncResult> {
  const integration = await db.query.integrations.findFirst({
    where: eq(integrations.id, connectionId),
  })
  if (!integration) return emptyResult('Connection not found')

  const connector = getConnector(integration.provider)
  if (!connector) {
    return emptyResult(`No connector for provider "${integration.provider}"`)
  }

  const config = integration.config as IntegrationConfig
  const jira: JiraSyncRun | undefined = integration.provider === 'jira'
    ? { snapshot: integration, sourceChanged: false, token: config.productId ? resolveConnectionToken(integration) : undefined }
    : undefined
  const checkpointWhere = () => jira ? jiraSyncSnapshot(jira.snapshot) : eq(integrations.id, connectionId)
  try {
    const jiraSource = jira?.token ? await resolveJiraSource({ token: jira.token }, config) : undefined
    if (jira && jiraSource && config.jiraSource && !sameJiraSource(config.jiraSource, jiraSource)) {
      await assertIntegrationScopeCanChange(integration)
      jira.sourceChanged = true
    }

    const result = await runSync({
      ...integration,
      config: jiraSource ? { ...config, jiraSource } : config,
      ...(jira?.sourceChanged ? { lastSyncAt: null, lastReconciledAt: null } : {}),
    }, connector, jira)
    const [saved] = await db
      .update(integrations)
      .set({
        ...(!result.error ? { lastSyncAt: new Date(), syncResumeFrom: result.resumeFrom ?? null } : {}),
        lastError: result.error ?? null,
        status: result.error ? 'error' : 'active',
        updatedAt: new Date(),
      })
      .where(checkpointWhere())
      .returning({ id: integrations.id })
    if (jira && !saved) return emptyResult('The Jira connection changed during sync. Try again.')
    if (result.error) await noticeFailure(integration, result.error)
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const [saved] = await db
      .update(integrations)
      .set({ lastError: message, status: 'error', updatedAt: new Date() })
      .where(checkpointWhere())
      .returning({ id: integrations.id })
    if (saved) await noticeFailure(integration, message)
    return emptyResult(message)
  }
}

/** Tell admins when a healthy connection starts failing; repeat failures stay quiet. */
async function noticeFailure(integration: typeof integrations.$inferSelect, message: string) {
  if (integration.status === 'error') return
  const { notifyIntegrationError } = await import('@/lib/db/notification-rules')
  await notifyIntegrationError(integration, message)
}
