import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import { db } from './index'
import { assetCapabilities, assets, products, recordProposals, workItems } from './schema'
import { decidedWorkItems, pendingProposalFor } from './capability-deliveries'
import { changedSinceCheck } from './record-proposals'
import { productAccessWhere } from './queries'
import { OPEN_WORK_ITEM_STATUSES } from '@/lib/work-item-buckets'

/** Whether a core feature's text was compared with the code, and still is what was compared. */
export type CheckState = 'checked' | 'never_checked' | 'changed_since_check'

export type ProductRecordAsset = {
  id: string
  name: string
  type: string
  repoPath?: string
  coreFeatures: { id: string; title: string; area?: string; check: CheckState }[]
  /** The commits its core features were checked at. More than one when they were checked at different times. */
  checkedCommits: string[]
  /** Delivered features and enhancements with no record decision and no waiting proposal. */
  unrecordedCount: number
  pendingProposalCount: number
  openIssueCount: number
  openDebtCount: number
}

export type ProductRecord = {
  product: { id: string; name: string; slug: string }
  assets: ProductRecordAsset[]
}

/** What every asset of a product does today, in titles, and where its record needs attention. */
export async function getProductRecord(productId: string, userId: string): Promise<ProductRecord | null> {
  const [product] = await db.select({ id: products.id, name: products.name, slug: products.slug }).from(products)
    .where(and(eq(products.id, productId), await productAccessWhere(userId)))
  if (!product) return null
  const assetRows = await db.select({ id: assets.id, name: assets.name, type: assets.type, repoPath: assets.repoPath }).from(assets)
    .where(and(eq(assets.productId, productId), isNull(assets.archivedAt))).orderBy(asc(assets.name))
  if (!assetRows.length) return { product, assets: [] }
  const ids = assetRows.map((a) => a.id)
  const [features, items, pending] = await Promise.all([
    db.select({
      id: assetCapabilities.id, assetId: assetCapabilities.assetId, title: assetCapabilities.title, area: assetCapabilities.area,
      verifiedAt: assetCapabilities.verifiedAt, verifiedCommit: assetCapabilities.verifiedCommit, updatedAt: assetCapabilities.updatedAt,
    }).from(assetCapabilities)
      .where(and(inArray(assetCapabilities.assetId, ids), eq(assetCapabilities.status, 'active'))).orderBy(asc(assetCapabilities.title)),
    db.select({ id: workItems.id, assetId: workItems.assetId, type: workItems.type, status: workItems.status }).from(workItems)
      .where(inArray(workItems.assetId, ids)),
    db.select({ assetId: recordProposals.assetId, n: count() }).from(recordProposals)
      .where(and(inArray(recordProposals.assetId, ids), eq(recordProposals.status, 'pending'))).groupBy(recordProposals.assetId),
  ])
  const delivered = items.filter((i) => (i.type === 'feature' || i.type === 'enhancement') && i.status === 'resolved').map((i) => i.id)
  const [decided, proposed] = await Promise.all([decidedWorkItems(delivered), pendingProposalFor(delivered)])
  const unrecorded = new Set(delivered.filter((id) => !decided.has(id) && !proposed.has(id)))
  const open = (OPEN_WORK_ITEM_STATUSES as readonly string[])

  return {
    product,
    assets: assetRows.map(({ repoPath, ...asset }) => {
      const mine = features.filter((f) => f.assetId === asset.id)
      const own = items.filter((i) => i.assetId === asset.id)
      return {
        ...asset,
        ...(repoPath ? { repoPath } : {}),
        coreFeatures: mine.map((f) => ({
          id: f.id, title: f.title, ...(f.area ? { area: f.area } : {}),
          check: !f.verifiedCommit ? 'never_checked' : changedSinceCheck(f) ? 'changed_since_check' : 'checked',
        })),
        checkedCommits: [...new Set(mine.flatMap((f) => f.verifiedCommit ?? []))],
        unrecordedCount: own.filter((i) => unrecorded.has(i.id)).length,
        pendingProposalCount: Number(pending.find((p) => p.assetId === asset.id)?.n ?? 0),
        openIssueCount: own.filter((i) => (i.type === 'bug' || i.type === 'ux') && open.includes(i.status)).length,
        openDebtCount: own.filter((i) => i.type === 'tech_debt' && open.includes(i.status)).length,
      }
    }),
  }
}
