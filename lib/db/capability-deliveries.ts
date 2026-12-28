// What built a capability. Each delivered work item is one row in
// asset_capability_deliveries: the first `introduced` the capability, later
// ones `improved` it. The release and version are read through the plan, so a
// plan attached to a release afterwards still completes the receipt.
import { and, eq, inArray } from 'drizzle-orm'
import { db } from './index'
import { assetCapabilities, assetCapabilityDeliveries, codePlans, releaseAssets, releases, specs, workItems } from './schema'
import type { ReleaseStatus } from '@/lib/types'

export type CapabilityDelivery = {
  id: string
  kind: 'introduced' | 'improved'
  /** One line: what this delivery added. */
  summary: string
  workItemId?: string
  workItemTitle?: string
  codePlanId?: string
  codePlanTitle?: string
  /** The plan's release now, not the one it had when the delivery was recorded. */
  releaseId?: string
  releaseName?: string
  releaseStatus?: ReleaseStatus
  /** This asset's version in that release. */
  releaseVersion?: string
  specId?: string
  specTitle?: string
  specVersion?: number
  /** Receipt text, kept when the rows it names are deleted. */
  originSummary: string
  createdAt: string
}

export function receiptText(r: { item: string; plan?: string | null; release?: string | null; version?: string | null }) {
  const parts = [r.item]
  if (r.plan) parts.push(`Plan: ${r.plan}`)
  if (r.release) parts.push(r.version ? `${r.release} (${r.version})` : r.release)
  return parts.join(' · ')
}

/** Every delivery of the given capabilities, oldest first, keyed by capability id. */
export async function deliveriesOf(capabilityIds: string[]): Promise<Map<string, CapabilityDelivery[]>> {
  const out = new Map<string, CapabilityDelivery[]>(capabilityIds.map((id) => [id, []]))
  if (!capabilityIds.length) return out
  const rows = await db
    .select({
      d: assetCapabilityDeliveries, workItemTitle: workItems.title, codePlanTitle: codePlans.title, specTitle: specs.title,
      releaseId: releases.id, releaseName: releases.name, releaseStatus: releases.status, releaseVersion: releaseAssets.version,
    })
    .from(assetCapabilityDeliveries)
    .innerJoin(assetCapabilities, eq(assetCapabilityDeliveries.capabilityId, assetCapabilities.id))
    .leftJoin(workItems, eq(assetCapabilityDeliveries.workItemId, workItems.id))
    .leftJoin(codePlans, eq(assetCapabilityDeliveries.codePlanId, codePlans.id))
    .leftJoin(specs, eq(assetCapabilityDeliveries.specId, specs.id))
    .leftJoin(releases, eq(codePlans.releaseId, releases.id))
    .leftJoin(releaseAssets, and(eq(releaseAssets.releaseId, releases.id), eq(releaseAssets.assetId, assetCapabilities.assetId)))
    .where(inArray(assetCapabilityDeliveries.capabilityId, capabilityIds))
  // SQLite keeps whole seconds, so the introduction breaks a tie.
  rows.sort((a, b) => a.d.createdAt.getTime() - b.d.createdAt.getTime() || Number(a.d.kind === 'improved') - Number(b.d.kind === 'improved'))
  for (const { d, ...r } of rows) {
    out.get(d.capabilityId)!.push({
      id: d.id,
      kind: d.kind as CapabilityDelivery['kind'],
      summary: d.summary,
      workItemId: d.workItemId ?? undefined,
      workItemTitle: r.workItemTitle ?? undefined,
      codePlanId: d.codePlanId ?? undefined,
      codePlanTitle: r.codePlanTitle ?? undefined,
      releaseId: r.releaseId ?? undefined,
      releaseName: r.releaseName ?? undefined,
      releaseStatus: (r.releaseStatus as ReleaseStatus | null) ?? undefined,
      releaseVersion: r.releaseVersion ?? undefined,
      specId: d.specId ?? undefined,
      specTitle: r.specTitle ?? undefined,
      specVersion: d.specVersion ?? undefined,
      originSummary: d.originSummary,
      createdAt: d.createdAt.toISOString(),
    })
  }
  return out
}

/** The given work items that already back a capability. */
export async function recordedWorkItems(workItemIds: string[]): Promise<Set<string>> {
  if (!workItemIds.length) return new Set()
  const rows = await db.select({ id: assetCapabilityDeliveries.workItemId }).from(assetCapabilityDeliveries)
    .where(inArray(assetCapabilityDeliveries.workItemId, workItemIds))
  return new Set(rows.map((r) => r.id!))
}

/**
 * Rewrite the receipt text of deliveries made by a release's plans (or one
 * plan) from what they link to now. Call it when a plan joins or leaves a
 * release and when a release ships, is renamed or is restamped. Deleting a
 * release deliberately doesn't call it: the text is what remembers the release.
 */
export async function refreshReceipts(target: { releaseId: string } | { codePlanId: string }) {
  const rows = await db
    .select({
      id: assetCapabilityDeliveries.id, current: assetCapabilityDeliveries.originSummary, item: workItems.title,
      plan: codePlans.title, release: releases.name, version: releaseAssets.version,
    })
    .from(assetCapabilityDeliveries)
    .innerJoin(assetCapabilities, eq(assetCapabilityDeliveries.capabilityId, assetCapabilities.id))
    .innerJoin(codePlans, eq(assetCapabilityDeliveries.codePlanId, codePlans.id))
    .leftJoin(workItems, eq(assetCapabilityDeliveries.workItemId, workItems.id))
    .leftJoin(releases, eq(codePlans.releaseId, releases.id))
    .leftJoin(releaseAssets, and(eq(releaseAssets.releaseId, releases.id), eq(releaseAssets.assetId, assetCapabilities.assetId)))
    .where('releaseId' in target ? eq(codePlans.releaseId, target.releaseId) : eq(codePlans.id, target.codePlanId))
  for (const r of rows) {
    // A deleted work item is only named in the stored text; keep that part.
    const item = r.item ? `WI: ${r.item}` : r.current.split(' · Plan: ')[0]
    const next = receiptText({ item, plan: r.plan, release: r.release, version: r.version })
    if (next !== r.current) {
      await db.update(assetCapabilityDeliveries).set({ originSummary: next }).where(eq(assetCapabilityDeliveries.id, r.id))
    }
  }
}
