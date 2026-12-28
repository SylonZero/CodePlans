// What built a capability. Each delivered work item is one row in
// asset_capability_deliveries: the first `introduced` the capability, later
// ones `improved` it. The release and version are read through the plan, so a
// plan attached to a release afterwards still completes the receipt.
import { and, eq, inArray } from 'drizzle-orm'
import { db } from './index'
import { createdBy, editedBy, type ArtifactActor } from './attribution'
import { decisionIsCurrent, lastApprovedVersion, subjectVersion } from './review-state'
import {
  assetCapabilities, assetCapabilityDeliveries, codePlans, recordProposalItems, recordProposals, releaseAssets, releases, specLinks, specs,
  workItemCodePlans, workItems,
} from './schema'
import type { ReleaseStatus } from '@/lib/types'

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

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

/**
 * The given work items the record already accounts for: they back a capability,
 * or a person decided they changed nothing.
 */
export async function decidedWorkItems(workItemIds: string[]): Promise<Set<string>> {
  if (!workItemIds.length) return new Set()
  const [delivered, unchanged] = await Promise.all([
    db.select({ id: assetCapabilityDeliveries.workItemId }).from(assetCapabilityDeliveries)
      .where(inArray(assetCapabilityDeliveries.workItemId, workItemIds)),
    db.select({ id: recordProposalItems.workItemId }).from(recordProposalItems)
      .innerJoin(recordProposals, eq(recordProposalItems.proposalId, recordProposals.id))
      .where(and(inArray(recordProposalItems.workItemId, workItemIds), eq(recordProposals.kind, 'no_change'), eq(recordProposals.status, 'accepted'))),
  ])
  return new Set([...delivered, ...unchanged].map((r) => r.id!))
}

/** The pending proposal about each of the given work items, if there is one. */
export async function pendingProposalFor(workItemIds: string[]): Promise<Map<string, string>> {
  if (!workItemIds.length) return new Map()
  const rows = await db.select({ itemId: recordProposalItems.workItemId, proposalId: recordProposalItems.proposalId }).from(recordProposalItems)
    .innerJoin(recordProposals, eq(recordProposalItems.proposalId, recordProposals.id))
    .where(and(inArray(recordProposalItems.workItemId, workItemIds), eq(recordProposals.status, 'pending')))
  return new Map(rows.map((r) => [r.itemId, r.proposalId]))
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

// ── Writing a delivery ───────────────────────────────────────────────────────

/** A record change that breaks a rule. Thrown inside a transaction so everything rolls back; the message is for the caller. */
export class RecordChangeError extends Error {}

/** Another delivery of the same work item got there first; its transaction rolls back. */
export class AlreadyRecordedError extends Error {}

/** The text of a removed capability: what it did, and why it went. */
export function removedDescription(description: string, reason: string) {
  return `${description ? description + '\n\n' : ''}**Removed:** ${reason}`
}

/**
 * Which version of a spec a delivery should pin by default: the current one
 * (null here) when an approval still covers its content, otherwise the latest
 * approved version (the agreed intent the work was built against), otherwise
 * the current one. Keyed by spec id; read before the transaction opens.
 */
export async function defaultPinnedVersions(workItemIds: string[]) {
  const pins = new Map<string, number | null>()
  if (!workItemIds.length) return pins
  const linked = await db.selectDistinct({ specId: specLinks.specId }).from(specLinks)
    .where(and(eq(specLinks.targetType, 'work_item'), inArray(specLinks.targetId, workItemIds)))
  for (const { specId } of linked) {
    const [approved, v] = await Promise.all([lastApprovedVersion('spec', specId), subjectVersion('spec', specId)])
    pins.set(specId, approved === null || decisionIsCurrent(approved, v) ? null : approved)
  }
  return pins
}

/**
 * The plan that delivered a work item: the one being closed when it is linked,
 * else the linked plan completed last, else one that is still going. Cancelled
 * plans delivered nothing.
 */
function deliveringPlan<P extends { id: string; status: string; updatedAt: Date }>(plans: P[], closing?: string): P | undefined {
  const newest = (status: string) => plans.filter((p) => p.status === status).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
  return plans.find((p) => p.id === closing) ?? newest('completed') ?? newest('active') ?? newest('draft')
}

export type DeliveryInput = {
  workItemId: string
  /** From defaultPinnedVersions, read before the transaction. */
  pins: Map<string, number | null>
  /** Add the delivery to this active capability on the item's asset; omit to create one. */
  capabilityId?: string
  /** Text for a new capability. Defaults to the item's own. */
  title?: string
  description?: string
  area?: string
  /** One line saying what the delivery added. Defaults to the item's title. */
  summary?: string
  specId?: string
  specVersion?: number
  /** Leave the spec out, rather than refuse, when several are linked and none was chosen. */
  allowAmbiguousSpec?: boolean
  /** The plan being closed. */
  codePlanId?: string
}

/** Write one work item's delivery, creating the capability when it introduces one. Runs inside the caller's transaction. */
export async function deliverWorkItem(tx: Tx, input: DeliveryInput, actor?: ArtifactActor) {
  const { workItemId, capabilityId } = input
  const item = await tx.query.workItems.findFirst({ where: eq(workItems.id, workItemId) })
  if (!item) throw new RecordChangeError('Work item not found')
  if (item.type !== 'feature' && item.type !== 'enhancement') {
    throw new RecordChangeError('Only features and enhancements go in the record. Bugs and tech debt stay in their own lists.')
  }
  if (item.status !== 'resolved') throw new RecordChangeError(`Resolve "${item.title}" first. The record holds delivered work only.`)
  if (!item.assetId) throw new RecordChangeError(`"${item.title}" has no asset. Set one first.`)

  const linkedSpecs = await tx.select({ spec: specs }).from(specLinks)
    .innerJoin(specs, eq(specLinks.specId, specs.id))
    .where(and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, workItemId), eq(specs.productId, item.productId)))
  const chosen = input.specId ? linkedSpecs.find((r) => r.spec.id === input.specId)?.spec : undefined
  if (!input.allowAmbiguousSpec) {
    if (!input.specId && linkedSpecs.length > 1) throw new RecordChangeError(`Several specs are linked to "${item.title}". Choose the one it delivered.`)
    if (input.specId && !chosen) throw new RecordChangeError(`That spec is not linked to "${item.title}".`)
  }
  const spec = chosen ?? (linkedSpecs.length === 1 ? linkedSpecs[0].spec : undefined)
  const askedVersion = spec && (!input.specId || spec === chosen) ? input.specVersion : undefined
  if (input.specVersion !== undefined && !input.allowAmbiguousSpec && (!spec || input.specVersion < 1 || input.specVersion > spec.version)) {
    throw new RecordChangeError(spec ? `The spec version must be between 1 and ${spec.version}.` : 'There is no linked spec to pin a version of.')
  }
  const specVersion = spec ? askedVersion ?? input.pins.get(spec.id) ?? spec.version : undefined

  let capability = capabilityId ? await tx.query.assetCapabilities.findFirst({ where: eq(assetCapabilities.id, capabilityId) }) : undefined
  if (capabilityId && (!capability || capability.assetId !== item.assetId || capability.status !== 'active')) {
    throw new RecordChangeError('The core feature must be a current one on the work item\'s asset.')
  }

  const linkedPlans = await tx.select({ plan: codePlans }).from(workItemCodePlans)
    .innerJoin(codePlans, eq(workItemCodePlans.codePlanId, codePlans.id))
    .where(eq(workItemCodePlans.workItemId, workItemId))
  const plan = deliveringPlan(linkedPlans.map((r) => r.plan), input.codePlanId)
  const release = plan?.releaseId ? await tx.query.releases.findFirst({ where: eq(releases.id, plan.releaseId) }) : undefined
  const stamp = release
    ? await tx.query.releaseAssets.findFirst({ where: and(eq(releaseAssets.releaseId, release.id), eq(releaseAssets.assetId, item.assetId)) })
    : undefined
  const originSummary = receiptText({ item: `WI: ${item.title}`, plan: plan?.title, release: release?.name, version: stamp?.version })

  const kind = capability ? 'improved' as const : 'introduced' as const
  if (!capability) {
    ;[capability] = await tx.insert(assetCapabilities).values({
      ...createdBy(actor),
      assetId: item.assetId,
      title: input.title?.trim() || item.title,
      description: input.description ?? item.description,
      area: (input.area ?? item.area)?.trim() || undefined,
      source: 'graduated',
      // Only the previous release reads these; the delivery below is the receipt.
      sourceSpecId: spec?.id,
      sourceSpecVersion: specVersion,
      originWorkItemId: item.id,
      originCodePlanId: plan?.id,
      originReleaseId: release?.id,
      originSummary,
    }).onConflictDoNothing().returning()
    if (!capability) throw new AlreadyRecordedError()
  }
  const [delivery] = await tx.insert(assetCapabilityDeliveries).values({
    ...createdBy(actor),
    capabilityId: capability.id,
    workItemId: item.id,
    codePlanId: plan?.id,
    kind,
    summary: input.summary?.trim() || item.title,
    specId: spec?.id,
    specVersion,
    originSummary,
  }).onConflictDoNothing().returning()
  if (!delivery) throw new AlreadyRecordedError()
  if (kind === 'improved') {
    ;[capability] = await tx.update(assetCapabilities).set({ ...editedBy(actor), updatedAt: new Date() })
      .where(eq(assetCapabilities.id, capability.id)).returning()
  }
  return { capability, delivery }
}
