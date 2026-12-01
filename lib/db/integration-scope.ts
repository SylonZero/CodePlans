import { and, eq, isNull } from 'drizzle-orm'
import { db } from './index'
import { codePlans, integrations, tasks, workItems } from './schema'

export type IntegrationRow = typeof integrations.$inferSelect
export class IntegrationScopeChangeError extends Error {}

const normalize = (value: unknown) =>
  typeof value === 'string' ? value.trim().replace(/\/$/, '').toLowerCase() : ''

export function integrationScopeChanged(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  return normalize(before.repo) !== normalize(after.repo) || normalize(before.baseUrl) !== normalize(after.baseUrl)
}

export async function hasIntegrationScopeDependents(id: string, database: Pick<typeof db, 'select'> = db): Promise<boolean> {
  const [items, linkedTasks, plans] = await Promise.all([
    database.select({ id: workItems.id }).from(workItems).where(eq(workItems.connectionId, id)).limit(1),
    database.select({ id: tasks.id }).from(tasks).where(eq(tasks.connectionId, id)).limit(1),
    database.select({ id: codePlans.id }).from(codePlans).where(eq(codePlans.connectionId, id)).limit(1),
  ])
  return items.length > 0 || linkedTasks.length > 0 || plans.length > 0
}

/** Changing the source could mix existing mirrors with issues from another source. */
export async function assertIntegrationScopeCanChange(existing: IntegrationRow, database: Pick<typeof db, 'select'> = db) {
  if (await hasIntegrationScopeDependents(existing.id, database)) {
    const scope = (existing.config as Record<string, unknown>).repo
    throw new IntegrationScopeChangeError(
      `This connection already mirrors items from ${String(scope ?? 'its current scope')}. Changing it to another scope `
      + 'would mix items from two sources. Add a new connection for it instead, and delete this one if you no longer need it.',
    )
  }
}

/** A sync can only write back to the settings and checkpoint it started from. */
export function jiraSyncSnapshot(integration: IntegrationRow) {
  return and(
    eq(integrations.id, integration.id),
    eq(integrations.config, integration.config),
    integration.authRef === null ? isNull(integrations.authRef) : eq(integrations.authRef, integration.authRef),
    integration.tokenEncrypted === null ? isNull(integrations.tokenEncrypted) : eq(integrations.tokenEncrypted, integration.tokenEncrypted),
    integration.lastSyncAt === null ? isNull(integrations.lastSyncAt) : eq(integrations.lastSyncAt, integration.lastSyncAt),
  )
}
