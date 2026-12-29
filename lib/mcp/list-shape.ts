// Response shape for MCP list tools (spec: External Intake & Triage §8.5 M1).
// Full objects for every row overflow an agent's context (75 KB for 15
// specs), so lists return a compact projection by default, a page at a time.
import type { AssetRecord, WorkItemWithContext } from '@/lib/db/queries'
import type { CodePlan } from '@/lib/types'

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

export type Page<T> = { items: T[]; total: number; nextCursor: string | null }

/** Opaque cursor: the offset of the next page. */
function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0
  const n = Number.parseInt(Buffer.from(cursor, 'base64url').toString('utf8'), 10)
  if (!Number.isFinite(n) || n < 0) throw new Error('Invalid cursor')
  return n
}

export function paginate<T>(rows: T[], opts: { limit?: number; cursor?: string } = {}): Page<T> {
  const limit = Math.min(Math.max(1, opts.limit ?? DEFAULT_LIMIT), MAX_LIMIT)
  const offset = decodeCursor(opts.cursor)
  const items = rows.slice(offset, offset + limit)
  const next = offset + limit
  return { items, total: rows.length, nextCursor: next < rows.length ? Buffer.from(String(next)).toString('base64url') : null }
}

/** One line per item: enough to choose what to fetch or act on. */
export function compactWorkItem(w: WorkItemWithContext) {
  return {
    id: w.id,
    title: w.title,
    type: w.type,
    severity: w.severity,
    status: w.status,
    product: w.productName,
    asset: w.assetName ?? null,
    area: w.area ?? null,
    tags: w.tags,
    origin: w.origin,
    ...(w.triageState ? { triageState: w.triageState } : {}),
    ...(w.declineReason ? { declineReason: w.declineReason } : {}),
    ...(w.externalKey ? { externalKey: w.externalKey } : {}),
    ...(w.externalState ? { externalState: w.externalState } : {}),
    ...(w.externalDeleted ? { externalDeleted: true } : {}),
    owner: w.ownerName ?? null,
    taskCount: w.taskCount,
    completedTaskCount: w.completedTaskCount,
    updatedAt: w.updatedAt,
  }
}

/** Specs without their body (fetch one with get_spec). */
export function compactSpec<S extends { body?: string; links?: { targetType: string; targetId: string }[] }>(spec: S) {
  const { body, links, ...rest } = spec
  return { ...rest, bodyLength: body?.length ?? 0, linkCount: links?.length ?? 0 }
}

/** Plans without their description (fetch one with get_code_plan). */
export function compactPlan(p: CodePlan & { productName: string }) {
  return {
    id: p.id,
    title: p.title,
    type: p.type,
    status: p.status,
    product: p.productName,
    taskCount: p.taskCount,
    completedTaskCount: p.completedTaskCount,
    ...(p.unplannedWorkItemCount ? { unplannedWorkItemCount: p.unplannedWorkItemCount } : {}),
    targetAssetIds: p.targetAssetIds,
    ...(p.releaseId ? { releaseId: p.releaseId, releaseName: p.releaseName, releaseStatus: p.releaseStatus } : {}),
    ...(p.deadline ? { deadline: p.deadline } : {}),
    ...(p.stale ? { stale: p.stale } : {}),
    updatedAt: p.updatedAt,
  }
}

/** An asset record with each delivery history reduced to its length and latest entry. */
export function compactRecord(r: AssetRecord) {
  const item = ({ id, title, type, status, severity }: AssetRecord['debt'][number]) => ({ id, title, type, status, severity })
  return {
    ...r,
    capabilities: r.capabilities.filter((c) => c.status === 'active').map((c) => {
      const last = c.deliveries.at(-1)
      return {
        id: c.id, title: c.title, description: c.description, ...(c.area ? { area: c.area } : {}), revision: c.revision,
        ...(c.verifiedAt ? { verifiedAt: c.verifiedAt, verifiedCommit: c.verifiedCommit } : {}),
        ...(c.changedSinceCheck ? { changedSinceCheck: true } : {}),
        deliveryCount: c.deliveries.length,
        ...(last ? { lastDelivery: { summary: last.summary, workItemId: last.workItemId, releaseName: last.releaseName, releaseStatus: last.releaseStatus } } : {}),
      }
    }),
    removed: r.capabilities.filter((c) => c.status === 'removed').map((c) => ({ id: c.id, title: c.title })),
    knownIssues: r.knownIssues.map(item),
    debt: r.debt.map(item),
  }
}
