// Agent-assisted review: a person's own decision recorded through an agent on
// their API key, ratification of approvals given elsewhere, and provenance
// that stays visible in the data, history, audit log and feed.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { db } from '@/lib/db'
import { apiKeys, organizationMembers, orgSettings, productSettings, reviewDecisions, reviewParticipants, reviews, syncLog, users } from '@/lib/db/schema'
import { createSpec, linkSpec, updateSpec, listSpecsWithReview } from '@/lib/db/specs'
import { setAssetOwners } from '@/lib/db/mutations'
import { addProductMember } from '@/lib/db/responsibilities'
import { createApiKey, revokeApiKey } from '@/lib/mcp/auth'
import {
  approveSpec, decideReview, requestReview, withdrawReview, addReviewers, removeReviewer, getReviewSummary, canRatify,
} from '@/lib/db/reviews'
import { checkActivation, getAgentDecisions, setOrgAgentDecisionsDefault, setProductAgentDecisions } from '@/lib/db/workflow'
import { registerEnterpriseHooks, resetEnterpriseHooks } from '@/lib/ee/registry'
import { getActivityFeed } from '@/lib/db/queries'
import { listNotifications } from '@/lib/db/notifications'
import type { ArtifactActor } from '@/lib/db/attribution'
import type { ReviewGateContext } from '@/lib/ee/types'

const ERIN = 'user-erin-ag' // editor, code owner of the API asset

beforeAll(runMigrations)
beforeEach(async () => {
  await seedFixtures()
  const d = db as any
  await d.insert(users).values({ id: ERIN, email: 'erin-ag@test.local', name: 'Erin', billingTier: 'free', role: 'editor', organizationId: F.org, featureFlags: {} })
  await d.insert(organizationMembers).values({ id: 'm-erin-ag', organizationId: F.org, userId: ERIN, role: 'editor', joinedAt: new Date() })
  await addProductMember({ productId: F.productShared, userId: F.bob, responsibility: 'architect', area: 'api' }, { id: F.alice })
  await setAssetOwners(F.assetApi, [ERIN], { id: F.alice })
})
afterEach(async () => {
  resetEnterpriseHooks()
  await (db as any).delete(orgSettings)
  await clearTables()
})

/** The owner acting through an agent on one of their keys, as the MCP route builds it. */
async function viaKey(userId: string, name = 'laptop-claude'): Promise<ArtifactActor> {
  const key = await createApiKey(userId, name, 'write')
  return { id: userId, kind: 'agent', key: { id: key.id, name, prefix: key.keyPrefix } }
}

/** A spec in the API area linked to the API asset: Bob (architect) and Erin (code owner) review it. */
async function apiSpec(author: string = F.alice) {
  const spec = await createSpec({ productId: F.productShared, title: 'Token API', body: 'Tokens last 1h.', specType: 'api', area: 'api' }, author)
  await linkSpec(spec.id, 'asset', F.assetApi, undefined, F.alice)
  return spec
}

/** A spec nobody is suggested for: whoever opens the review picks the reviewers. */
const plainSpec = (author: string = ERIN, title = 'Plain spec') =>
  createSpec({ productId: F.productShared, title, body: 'Body.', specType: 'feature', area: 'ui' }, author)

const participant = async (reviewId: string, userId: string) =>
  (await db.query.reviewParticipants.findFirst({ where: and(eq(reviewParticipants.reviewId, reviewId), eq(reviewParticipants.userId, userId)) }))!

describe('a decision recorded through an agent', () => {
  it("is the key owner's, stored with the key, in the history and the audit log", async () => {
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    const bob = await viaKey(F.bob)
    const result = await decideReview(review.id, 'approved', 'Looks right', bob, { expectedVersion: 1 })
    expect(result).toMatchObject({ state: 'open', version: 1, approvedNow: false })

    expect(await participant(review.id, F.bob)).toMatchObject({
      decision: 'approved', decidedVia: 'agent', decidedViaKeyId: bob.key!.id, decidedViaKeyName: 'laptop-claude', decidedViaKeyPrefix: bob.key!.prefix, ratified: false,
    })
    const history = await db.select().from(reviewDecisions).where(eq(reviewDecisions.reviewId, review.id))
    expect(history).toEqual([expect.objectContaining({ userId: F.bob, decision: 'approved', via: 'agent', viaKeyName: 'laptop-claude', version: 1, note: 'Looks right' })])
    const [event] = await db.select().from(syncLog).where(and(eq(syncLog.entityId, spec.id), eq(syncLog.event, 'review_approved')))
    expect(event).toMatchObject({ actorId: F.bob, actorKind: 'agent' })
    expect(event.payload).toMatchObject({ via: 'agent', viaKeyId: bob.key!.id, viaKeyName: 'laptop-claude' })
    // The note lands in the discussion as written through an agent.
    const summary = await getReviewSummary('spec', spec.id, F.alice)
    expect(summary.current!.participants.find((p) => p.userId === F.bob)).toMatchObject({ decidedVia: 'agent', decidedViaKeyName: 'laptop-claude' })
    expect(summary.current!.agentInvolved).toBe(true)
  })

  it('needs the version the person reviewed and refuses one the content has moved past', async () => {
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    const bob = await viaKey(F.bob)
    await expect(decideReview(review.id, 'approved', undefined, bob)).rejects.toThrow('expectedVersion')
    await updateSpec(spec.id, { body: 'Tokens last 2h.' }, F.alice)
    await expect(decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 1 })).rejects.toThrow('not the current content')
    expect((await participant(review.id, F.bob)).decision).toBe('pending')
    expect(await db.select().from(reviewDecisions).where(eq(reviewDecisions.reviewId, review.id))).toEqual([])
    await expect(decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 2 })).resolves.toMatchObject({ version: 2 })
  })

  it('passes the same participant and role checks as the app', async () => {
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    await expect(decideReview(review.id, 'approved', undefined, await viaKey(F.alice), { expectedVersion: 1 })).rejects.toThrow('Only reviewers')
    await expect(decideReview(review.id, 'approved', undefined, await viaKey(F.carol), { expectedVersion: 1 })).rejects.toThrow('accessible')
  })

  it('leaves the agent-recorded decision in the history when the person re-decides in the app', async () => {
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    await decideReview(review.id, 'commented', 'Reading it', await viaKey(F.bob), { expectedVersion: 1 })
    await decideReview(review.id, 'approved', undefined, { id: F.bob, kind: 'user' })
    expect(await participant(review.id, F.bob)).toMatchObject({ decision: 'approved', decidedVia: 'user', decidedViaKeyId: null })
    const summary = await getReviewSummary('spec', spec.id, F.alice)
    expect(summary.current!.decisions.map((d) => [d.decision, d.via, d.viaKeyName])).toEqual([['commented', 'agent', 'laptop-claude'], ['approved', 'user', null]])
  })

  it('keeps the provenance shown after the key is revoked or deleted', async () => {
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    const bob = await viaKey(F.bob)
    await decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 1 })
    await revokeApiKey(bob.key!.id, F.bob)
    await (db as any).delete(apiKeys).where(eq(apiKeys.id, bob.key!.id))
    const p = (await getReviewSummary('spec', spec.id, F.alice)).current!.participants.find((x) => x.userId === F.bob)!
    expect(p).toMatchObject({ decidedVia: 'agent', decidedViaKeyName: 'laptop-claude', decidedViaKeyPrefix: bob.key!.prefix })
    const [history] = await db.select().from(reviewDecisions).where(eq(reviewDecisions.reviewId, review.id))
    expect(history).toMatchObject({ via: 'agent', viaKeyId: null, viaKeyName: 'laptop-claude' })
  })

  it('reads as agent-recorded in the activity feed and notifications', async () => {
    const spec = await plainSpec(F.alice)
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id, reviewers: [{ userId: F.bob, required: true }] }, { id: F.alice })
    await decideReview(review.id, 'approved', undefined, await viaKey(F.bob), { expectedVersion: 1 })
    const feed = await getActivityFeed(F.alice)
    expect(feed).toContainEqual(expect.objectContaining({ userName: 'Bob', title: 'approved a spec (v1) via agent (key: laptop-claude)', description: 'Plain spec' }))
    expect((await listNotifications(F.alice)).map((n) => n.title)).toContain('Bob approved Plain spec v1 via agent')
  })
})

describe('agent decisions setting', () => {
  it('inherits the org default and refuses agent decisions where blocked, but not app ones', async () => {
    expect(await getAgentDecisions(F.productShared)).toEqual({ value: 'allowed', inherited: true })
    await setOrgAgentDecisionsDefault(F.org, 'blocked', { id: F.alice })
    expect(await getAgentDecisions(F.productShared)).toEqual({ value: 'blocked', inherited: true })
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    await expect(decideReview(review.id, 'approved', undefined, await viaKey(F.bob), { expectedVersion: 1 })).rejects.toThrow('blocks recording review decisions')
    expect((await approveSpec({ specId: spec.id, expectedVersion: 1 }, await viaKey(ERIN))).error).toContain('blocks recording review decisions')
    await expect(decideReview(review.id, 'approved', undefined, { id: F.bob })).resolves.toMatchObject({ version: 1 })
    await setProductAgentDecisions(F.productShared, 'allowed', { id: F.alice })
    expect(await getAgentDecisions(F.productShared)).toEqual({ value: 'allowed', inherited: false })
  })

  it('can be changed only by those who set the workflow level', async () => {
    await expect(setProductAgentDecisions(F.productShared, 'blocked', { id: ERIN })).rejects.toThrow('engineering manager')
    await expect(setOrgAgentDecisionsDefault(F.org, 'blocked', { id: F.bob })).rejects.toThrow('org owner or admin')
    await addProductMember({ productId: F.productShared, userId: ERIN, responsibility: 'eng_manager' }, { id: F.alice })
    await expect(setProductAgentDecisions(F.productShared, 'blocked', { id: ERIN })).resolves.toMatchObject({ value: 'blocked' })
  })
})

describe('ratification', () => {
  it('needs a note and a permitted role: org admins, architects and engineering managers', async () => {
    expect(await canRatify(F.alice, F.productShared)).toBe(true)
    expect(await canRatify(F.bob, F.productShared)).toBe(true)
    expect(await canRatify(ERIN, F.productShared)).toBe(false)
    const spec = await apiSpec()
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id }, { id: F.alice })
    const erin = await viaKey(ERIN)
    const bob = await viaKey(F.bob)
    await expect(decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 1, ratified: true })).rejects.toThrow('needs a note')
    await expect(decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 1, ratified: true, ratificationNote: '  ' })).rejects.toThrow('needs a note')
    await expect(decideReview(review.id, 'commented', 'x', bob, { expectedVersion: 1, ratified: true, ratificationNote: 'n' })).rejects.toThrow('Only an approval')
    await expect(decideReview(review.id, 'approved', undefined, erin, { expectedVersion: 1, ratified: true, ratificationNote: 'Priya said yes' })).rejects.toThrow('ratify')
    const note = 'Approved verbally by Priya at the 3 Nov architecture sync'
    await decideReview(review.id, 'approved', undefined, bob, { expectedVersion: 1, ratified: true, ratificationNote: note })
    expect(await participant(review.id, F.bob)).toMatchObject({ ratified: true, ratificationNote: note, decidedVia: 'agent' })
    // A ratified approval counts like any other.
    expect((await decideReview(review.id, 'approved', undefined, erin, { expectedVersion: 1 })).state).toBe('approved')
    expect((await getReviewSummary('spec', spec.id, F.alice)).approval).toMatchObject({ agentRecorded: true, ratified: true })
    const feed = await getActivityFeed(F.alice)
    expect(feed.map((f) => f.title)).toContain(`ratified approval of a spec (v1) via agent (key: laptop-claude) — "${note}"`)
  })

  it('lets a ratifier review a completed plan retroactively, and nobody else', async () => {
    await expect(requestReview({ subjectType: 'code_plan', subjectId: F.planCompleted }, { id: F.alice })).rejects.toThrow('retroactive')
    await expect(requestReview({ subjectType: 'code_plan', subjectId: F.planCompleted, retroactive: true }, { id: ERIN })).rejects.toThrow('ratify')
    const review = await requestReview({ subjectType: 'code_plan', subjectId: F.planCompleted, retroactive: true, reviewers: [{ userId: F.bob }] }, await viaKey(F.alice))
    expect(review).toMatchObject({ retroactive: true, requestedByKind: 'agent', requestedViaKeyName: 'laptop-claude' })
  })
})

describe('approve_spec', () => {
  it('approves and activates a delivered spec in one call, as a retroactive review', async () => {
    const spec = await plainSpec(ERIN, 'Delivered spec')
    await linkSpec(spec.id, 'code_plan', F.planCompleted, 'creates', F.alice)
    expect((await listSpecsWithReview(F.alice, { needsApproval: true })).map((s) => [s.title, s.deliveryState])).toEqual([['Delivered spec', 'delivered']])
    const alice = await viaKey(F.alice)
    const result = await approveSpec({ specId: spec.id, expectedVersion: 1 }, alice, { activate: true })
    expect(result).toMatchObject({ approved: true, alreadyApproved: false, activated: true, status: 'active', reviewState: 'approved', retroactive: true, stillWaitingOn: [], error: null })
    const review = (await db.query.reviews.findFirst({ where: eq(reviews.id, result.reviewId!) }))!
    expect(review).toMatchObject({ retroactive: true, requestedByKind: 'agent', requestedViaKeyId: alice.key!.id })
    const [activated] = await db.select().from(syncLog).where(and(eq(syncLog.entityId, spec.id), eq(syncLog.event, 'activated')))
    expect(activated).toMatchObject({ actorKind: 'agent' })
    expect(activated.payload).toMatchObject({ via: 'agent', viaKeyName: 'laptop-claude' })
    expect(await listSpecsWithReview(F.alice, { needsApproval: true })).toEqual([])

    // Safe to repeat: nothing new is recorded.
    const again = await approveSpec({ specId: spec.id, expectedVersion: 1 }, alice, { activate: true })
    expect(again).toMatchObject({ approved: true, alreadyApproved: true, activated: false, status: 'active', error: null })
    expect(await db.select().from(reviewDecisions).where(eq(reviewDecisions.reviewId, review.id))).toHaveLength(1)
  })

  it('approves an active, unapproved spec in place', async () => {
    const spec = await plainSpec(ERIN)
    await updateSpec(spec.id, { status: 'active' }, ERIN)
    const result = await approveSpec({ specId: spec.id, expectedVersion: 1 }, await viaKey(F.alice), { activate: true })
    expect(result).toMatchObject({ approved: true, activated: false, status: 'active', reviewState: 'approved', error: null })
  })

  it('in a gated product, does not activate a spec still waiting on other required reviewers', async () => {
    await (db as any).insert(productSettings).values({ productId: F.productShared, workflowLevel: 'gated' })
    const spec = await apiSpec()
    const result = await approveSpec({ specId: spec.id, expectedVersion: 1 }, await viaKey(ERIN), { activate: true })
    expect(result).toMatchObject({ approved: true, activated: false, reviewState: 'open', status: 'in_review', stillWaitingOn: [{ userId: F.bob, name: 'Bob' }], error: null })
    expect((await checkActivation({ subjectType: 'spec', subjectId: spec.id, transition: 'activate', actor: { id: ERIN } })).allowed).toBe(false)
  })

  it('lets someone approve a draft their agent wrote, until they edit it in person', async () => {
    const draft = await createSpec({ productId: F.productShared, title: 'Agent draft', body: 'Body.', specType: 'feature', area: 'ui' }, F.alice, 'agent')
    const alice = await viaKey(F.alice)
    expect(await approveSpec({ specId: draft.id, expectedVersion: 1 }, alice)).toMatchObject({ approved: true, reviewState: 'approved', error: null })
    // Rewriting it in the app makes it their own work: the new version needs someone else.
    await updateSpec(draft.id, { body: 'My own words.' }, F.alice)
    expect((await approveSpec({ specId: draft.id, expectedVersion: 2 }, alice)).error).toContain('You wrote this spec')
  })

  it("won't let someone approve their own spec alone, refuses a stale version, and reports each item separately", async () => {
    const own = await plainSpec(F.alice, 'Mine')
    const other = await plainSpec(ERIN, 'Theirs')
    await updateSpec(other.id, { body: 'Changed.' }, ERIN)
    const alice = await viaKey(F.alice)
    const [mine, stale] = [await approveSpec({ specId: own.id, expectedVersion: 1 }, alice), await approveSpec({ specId: other.id, expectedVersion: 1 }, alice)]
    expect(mine.error).toContain('someone else needs to approve it')
    expect(stale.error).toContain('not the current content')
    // A refused version opens nothing.
    expect(await db.select().from(reviews).where(eq(reviews.subjectId, other.id))).toEqual([])
    expect((await approveSpec({ specId: other.id, expectedVersion: 2 }, alice)).approved).toBe(true)
  })

  it('passes the approvals relied on to the review gate hook', async () => {
    const seen: ReviewGateContext[] = []
    registerEnterpriseHooks({ reviewGate: (ctx) => { seen.push(ctx); return { allowed: true, reasons: [] } } })
    const spec = await plainSpec(ERIN)
    await approveSpec({ specId: spec.id, expectedVersion: 1, ratified: true, ratificationNote: 'Agreed in standup' }, await viaKey(F.alice), { activate: true })
    expect(seen.at(-1)).toMatchObject({ approved: true, decidedVia: ['agent'], ratified: true })
    const check = await checkActivation({ subjectType: 'spec', subjectId: spec.id, transition: 'activate', actor: { id: F.alice } })
    expect(check.approvalNote).toBeNull() // open workflow: nothing to warn about
  })
})

describe('managing a review through an agent', () => {
  it('records requests, added and removed reviewers and withdrawals as via agent', async () => {
    const spec = await plainSpec(F.alice)
    const alice = await viaKey(F.alice)
    const review = await requestReview({ subjectType: 'spec', subjectId: spec.id, reviewers: [{ userId: F.bob }] }, alice)
    expect((await participant(review.id, F.bob)).addedVia).toBe('agent')
    await addReviewers(review.id, [{ userId: ERIN }], alice)
    expect((await participant(review.id, ERIN)).addedVia).toBe('agent')
    await removeReviewer(review.id, ERIN, alice)
    await withdrawReview(review.id, alice)
    expect((await db.query.reviews.findFirst({ where: eq(reviews.id, review.id) }))).toMatchObject({ state: 'withdrawn', closedVia: 'agent' })
    const events = await db.select().from(syncLog).where(eq(syncLog.entityId, spec.id))
    for (const name of ['review_requested', 'review_reviewer_removed', 'review_withdrawn']) {
      const e = events.find((x) => x.event === name)!
      expect(e).toMatchObject({ actorKind: 'agent' })
      expect(e.payload).toMatchObject({ via: 'agent', viaKeyName: 'laptop-claude' })
    }
    const view = (await getReviewSummary('spec', spec.id, F.alice)).history[0]
    expect(view).toMatchObject({ requestedVia: 'agent', closedVia: 'agent', agentInvolved: true })
  })
})
