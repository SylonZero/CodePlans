import { and, eq, inArray } from 'drizzle-orm'
import { db } from './index'
import { codePlans, reviewDeferrals, reviews, specs } from './schema'
import { ForbiddenError, NOT_ACCESSIBLE_MESSAGE, getProductRole } from './authz'

/** The content stamp a deferral's untilChanged watches: the subject's current version. */
function stampOf(version: number) {
  return `v${version}`
}

export type DeferralInput = { until?: string; untilChanged?: boolean }

/**
 * Defer a review out of this person's queue until a time, or until the
 * subject's content changes (its version moves), or both. Per person; never
 * touches the review itself.
 */
export async function deferReview(userId: string, reviewId: string, opts: DeferralInput) {
  const review = await db.query.reviews.findFirst({ where: eq(reviews.id, reviewId) })
  if (!review || (await getProductRole(userId, review.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  if (!opts.until && !opts.untilChanged) throw new Error('Say until when (an ISO date), or untilChanged, or both.')
  let until: Date | null = null
  if (opts.until) {
    until = new Date(opts.until)
    if (Number.isNaN(until.getTime())) throw new Error('until must be an ISO date or timestamp, e.g. 2026-12-17')
    if (until.getTime() <= Date.now()) throw new Error('until must be in the future')
  }
  const version = review.subjectType === 'spec'
    ? (await db.query.specs.findFirst({ where: eq(specs.id, review.subjectId) }))?.version
    : (await db.query.codePlans.findFirst({ where: eq(codePlans.id, review.subjectId) }))?.revision
  if (version === undefined) throw new Error("The review's subject no longer exists")
  const subjectStamp = stampOf(version)
  const existing = await db.query.reviewDeferrals.findFirst({
    where: and(eq(reviewDeferrals.userId, userId), eq(reviewDeferrals.reviewId, reviewId)),
  })
  if (existing) {
    await db.update(reviewDeferrals)
      .set({ until, untilChanged: !!opts.untilChanged, subjectStamp, createdAt: new Date() })
      .where(eq(reviewDeferrals.id, existing.id))
  } else {
    await db.insert(reviewDeferrals).values({ reviewId, userId, until, untilChanged: !!opts.untilChanged, subjectStamp })
  }
  return { deferred: true, reviewId, until: until?.toISOString() ?? null, untilChanged: !!opts.untilChanged, subjectVersion: version }
}

/**
 * Cancel this person's deferral of a review, so it comes back into their queue
 * right away. Deletes only their own deferral row; never touches the review or
 * anyone else's deferral. Safe to repeat: with nothing deferred it succeeds and
 * says so. A deferral that had already lapsed but was still stored counts as
 * removed.
 */
export async function undeferReview(userId: string, reviewId: string) {
  const review = await db.query.reviews.findFirst({ where: eq(reviews.id, reviewId) })
  if (!review || (await getProductRole(userId, review.productId)) === 'none') throw new ForbiddenError(NOT_ACCESSIBLE_MESSAGE)
  const existing = await db.query.reviewDeferrals.findFirst({
    where: and(eq(reviewDeferrals.userId, userId), eq(reviewDeferrals.reviewId, reviewId)),
  })
  if (!existing) return { undeferred: false, reviewId, note: 'It was not deferred.' }
  await db.delete(reviewDeferrals).where(eq(reviewDeferrals.id, existing.id))
  return { undeferred: true, reviewId }
}

/**
 * Review ids currently deferred out of this person's queue: still in time, and
 * (for untilChanged deferrals) still on the content version they were made at.
 */
export async function activeDeferrals(userId: string, rows: { reviewId: string | null; version: number }[]): Promise<Set<string>> {
  const reviewIds = [...new Set(rows.map((r) => r.reviewId).filter((x): x is string => !!x))]
  if (!reviewIds.length) return new Set()
  const deferrals = await db.select().from(reviewDeferrals)
    .where(and(eq(reviewDeferrals.userId, userId), inArray(reviewDeferrals.reviewId, reviewIds)))
  const now = Date.now()
  const versionOf = new Map(rows.map((r) => [r.reviewId, r.version]))
  const active = new Set<string>()
  for (const d of deferrals) {
    const inTime = d.until === null || d.until.getTime() > now
    const unchanged = !d.untilChanged || d.subjectStamp === stampOf(versionOf.get(d.reviewId) ?? 0)
    if (inTime && unchanged) active.add(d.reviewId)
  }
  return active
}
