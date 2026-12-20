import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { eq } from 'drizzle-orm'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { db } from '@/lib/db'
import { reviewDeferrals, reviews, specs } from '@/lib/db/schema'
import { NOT_ACCESSIBLE_MESSAGE } from '@/lib/db/authz'
import { POST } from '@/app/api/mcp/[transport]/route'

// The voice session additions: speakable headlines and compact JSON (T5),
// `since` on My Work and notifications (T6), snooze and defer (T7), and the
// decision channel (T8), through the real handler and SDK.

async function request(body: unknown, token?: string) {
  return POST(new NextRequest('http://localhost:3000/api/mcp/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  }))
}

async function rpc(method: string, params: unknown, token: string) {
  const response = await request({ jsonrpc: '2.0', id: 1, method, params }, token)
  expect(response.status).toBe(200)
  const body = await response.text()
  const message = response.headers.get('content-type')?.includes('text/event-stream')
    ? JSON.parse(body.split('\n').find((line) => line.startsWith('data: '))!.slice(6))
    : JSON.parse(body)
  expect(message.error).toBeUndefined()
  return message.result
}

async function call(name: string, args: unknown, token: string) {
  const result = await rpc('tools/call', { name, arguments: args }, token)
  return { isError: !!result.isError, text: result.content?.[0]?.text ?? '' }
}

async function callJson(name: string, args: unknown, token: string) {
  const { isError, text } = await call(name, args, token)
  expect(isError, text.slice(0, 300)).toBe(false)
  return JSON.parse(text)
}

/** A spec bob wrote, with a review open for alice. */
async function bobReviewForAlice(bobWrite: string) {
  const spec = await callJson('create_spec', {
    productId: F.productShared, title: 'Auth service spec', body: '# Auth\nBody', specType: 'feature',
  }, bobWrite)
  const review = await callJson('request_review', {
    subjectType: 'spec', subjectId: spec.id, reviewerEmails: ['alice@test.local'],
  }, bobWrite)
  return { spec, review }
}

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(clearTables)

describe('speakable headlines and compact JSON (T5)', () => {
  let aliceReview: string
  let bobWrite: string
  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('puts a plain spoken headline on every review queue row', async () => {
    await bobReviewForAlice(bobWrite)
    const summary = await callJson('get_review_queue', {}, aliceReview)
    expect(summary.next.length).toBeGreaterThan(0)
    for (const row of summary.next) {
      expect(typeof row.headline).toBe('string')
      expect(row.headline).toMatch(/[.!?]$/)
      expect(row.headline.split(' ').length).toBeLessThanOrEqual(20)
      expect(row.headline).not.toMatch(/https?:|\*\*|`|#/)
      expect(row.headline).not.toContain(row.subjectId)
      expect(row.headline).not.toContain(row.reviewId)
    }
    expect(summary.next[0].headline).toContain('Auth service spec spec'.split(' ')[0])
    const page = await callJson('get_review_queue', { limit: 5 }, aliceReview)
    for (const row of page.items) expect(typeof row.headline).toBe('string')
  })

  it('puts a spoken headline on every My Work item', async () => {
    await bobReviewForAlice(bobWrite)
    const work = await callJson('get_my_work', {}, aliceReview)
    expect(work.needsYou.length).toBeGreaterThan(0)
    for (const item of work.needsYou) {
      expect(typeof item.headline).toBe('string')
      expect(item.headline).toMatch(/[.!?]$/)
      expect(item.headline.split(' ').length).toBeLessThanOrEqual(20)
      expect(item.headline).not.toContain('http')
    }
    const review = work.needsYou.find((i: { kind: string }) => i.kind === 'review')
    expect(review.headline).toContain('Auth service spec')
    expect(review.headline).toContain('review')
  })

  it('emits compact JSON without indentation', async () => {
    await bobReviewForAlice(bobWrite)
    const work = await call('get_my_work', {}, aliceReview)
    expect(work.text).not.toContain('\n  ')
    expect(work.text.startsWith('{')).toBe(true)
    expect(JSON.parse(work.text)).toHaveProperty('needsYou')
    const queue = await call('get_review_queue', {}, aliceReview)
    expect(queue.text).not.toContain('\n  ')
  })
})

describe('since on My Work and notifications (T6)', () => {
  let aliceReview: string
  let bobWrite: string
  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('marks My Work rows new or changed since a timestamp and returns checkedAt', async () => {
    const { spec } = await bobReviewForAlice(bobWrite)
    const work = await callJson('get_my_work', {}, aliceReview)
    expect(Date.parse(work.checkedAt)).not.toBeNaN()
    expect(work.needsYou.every((i: { isNew?: boolean; isChanged?: boolean }) => !i.isNew && !i.isChanged)).toBe(true)

    const before = new Date(Date.now() - 60_000).toISOString()
    const sincePast = await callJson('get_my_work', { since: before }, aliceReview)
    const review = sincePast.needsYou.find((i: { kind: string }) => i.kind === 'review')
    expect(review.isNew).toBe(true)
    expect(review.isChanged).toBeUndefined()

    const after = new Date(Date.now() + 60_000).toISOString()
    const sinceFuture = await callJson('get_my_work', { since: after }, aliceReview)
    expect(sinceFuture.needsYou.every((i: { isNew?: boolean; isChanged?: boolean }) => !i.isNew && !i.isChanged)).toBe(true)

    // The subject moves after `since` but was requested before it: changed, not new.
    const now = new Date().toISOString()
    await db.update(specs).set({ updatedAt: new Date(Date.now() + 120_000) }).where(eq(specs.id, spec.id))
    const sinceNow = await callJson('get_my_work', { since: now }, aliceReview)
    const changed = sinceNow.needsYou.find((i: { kind: string }) => i.kind === 'review')
    expect(changed.isChanged).toBe(true)
    expect(changed.isNew).toBeUndefined()
  })

  it('rejects a bad since timestamp', async () => {
    const { isError, text } = await call('get_my_work', { since: 'yesterday-ish' }, aliceReview)
    expect(isError).toBe(true)
    expect(text).toContain('ISO timestamp')
  })

  it('filters notifications by since and returns checkedAt', async () => {
    const { spec } = await bobReviewForAlice(bobWrite)
    const listed = await callJson('list_notifications', {}, aliceReview)
    expect(listed.notifications.length).toBeGreaterThan(0)
    expect(Date.parse(listed.checkedAt)).not.toBeNaN()

    const past = await callJson('list_notifications', { since: new Date(Date.now() - 60_000).toISOString() }, aliceReview)
    expect(past.notifications.length).toBe(listed.notifications.length)

    const future = await callJson('list_notifications', { since: new Date(Date.now() + 60_000).toISOString() }, aliceReview)
    expect(future.notifications).toEqual([])

    const bad = await call('list_notifications', { since: 'nope' }, aliceReview)
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('ISO timestamp')
    expect(spec.id).toBeTruthy()
  })
})

describe('snooze and defer (T7)', () => {
  let aliceReview: string
  let bobWrite: string
  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('snoozes notifications out of the list until the time passes, with a review key', async () => {
    await bobReviewForAlice(bobWrite)
    const listed = (await callJson('list_notifications', {}, aliceReview)).notifications
    expect(listed.length).toBeGreaterThan(0)
    const until = new Date(Date.now() + 86_400_000).toISOString()
    const snoozed = await callJson('snooze_notifications', { ids: listed.map((n: { id: string }) => n.id), until }, aliceReview)
    expect(snoozed).toMatchObject({ snoozed: listed.length, until })
    expect((await callJson('list_notifications', {}, aliceReview)).notifications).toEqual([])

    const past = await call('snooze_notifications', { ids: listed.map((n: { id: string }) => n.id), until: '2020-01-01' }, aliceReview)
    expect(past.isError).toBe(true)
    expect(past.text).toContain('in the future')
  })

  it('defers a review out of the queue and suggestedPass, and counts it in the summary', async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    const before = await callJson('get_review_queue', {}, aliceReview)
    expect(before.next.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(true)
    expect(before.deferred).toEqual({ total: 0, blocking: 0 })

    const until = new Date(Date.now() + 86_400_000).toISOString()
    const deferred = await callJson('defer_review_item', { reviewId: review.id, until }, aliceReview)
    expect(deferred).toMatchObject({ deferred: true, reviewId: review.id, until, untilChanged: false })

    const after = await callJson('get_review_queue', {}, aliceReview)
    expect(after.next.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(false)
    expect(after.sections.every((s: { count: number }) => s.count === 0)).toBe(true)
    expect(after.suggestedPass).toEqual([])
    expect(after.total).toBe(0)
    expect(after.deferred.total).toBe(1)

    const drill = await callJson('get_review_queue', { limit: 25 }, aliceReview)
    expect(drill.items.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(false)
  })

  it('brings a deferred review back when the content changes (untilChanged)', async () => {
    const { spec, review } = await bobReviewForAlice(bobWrite)
    await callJson('defer_review_item', { reviewId: review.id, untilChanged: true }, aliceReview)
    const deferred = await callJson('get_review_queue', {}, aliceReview)
    expect(deferred.total).toBe(0)
    expect(deferred.deferred.total).toBe(1)

    await callJson('update_spec', { id: spec.id, body: '# Auth\nChanged body', expectedVersion: 1 }, bobWrite)
    const back = await callJson('get_review_queue', {}, aliceReview)
    expect(back.next.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(true)
    expect(back.deferred.total).toBe(0)
  })

  it('rejects a defer with nothing to defer on, a past date, and a read-only key', async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    const nothing = await call('defer_review_item', { reviewId: review.id }, aliceReview)
    expect(nothing.isError).toBe(true)
    expect(nothing.text).toContain('untilChanged')
    const past = await call('defer_review_item', { reviewId: review.id, until: '2020-01-01' }, aliceReview)
    expect(past.isError).toBe(true)
    expect(past.text).toContain('in the future')
    const read = await createApiKey(F.alice, 'read only', 'read')
    const denied = await call('defer_review_item', { reviewId: review.id, untilChanged: true }, read.plaintext)
    expect(denied.isError).toBe(true)
    expect(denied.text).toContain('read-only')
  })
})

describe('undefer', () => {
  let aliceReview: string
  let bobWrite: string
  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('brings a deferred review back into the queue and drops the deferred count', async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    const reviewBefore = await db.select().from(reviews).where(eq(reviews.id, review.id))
    const until = new Date(Date.now() + 86_400_000).toISOString()
    await callJson('defer_review_item', { reviewId: review.id, until }, aliceReview)
    const deferred = await callJson('get_review_queue', {}, aliceReview)
    expect(deferred.total).toBe(0)
    expect(deferred.deferred.total).toBe(1)

    const undeferred = await callJson('undefer_review_item', { reviewId: review.id }, aliceReview)
    expect(undeferred).toEqual({ undeferred: true, reviewId: review.id })

    const back = await callJson('get_review_queue', {}, aliceReview)
    expect(back.next.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(true)
    expect(back.suggestedPass.length).toBeGreaterThan(0)
    expect(back.deferred).toEqual({ total: 0, blocking: 0 })
    const drill = await callJson('get_review_queue', { limit: 25 }, aliceReview)
    expect(drill.items.some((r: { reviewId: string }) => r.reviewId === review.id)).toBe(true)
    // The review itself is untouched.
    expect(await db.select().from(reviews).where(eq(reviews.id, review.id))).toEqual(reviewBefore)
  })

  it('succeeds as a no-op when nothing is deferred, and is safe to repeat', async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    const first = await callJson('undefer_review_item', { reviewId: review.id }, aliceReview)
    expect(first).toEqual({ undeferred: false, reviewId: review.id, note: 'It was not deferred.' })

    await callJson('defer_review_item', { reviewId: review.id, untilChanged: true }, aliceReview)
    expect((await callJson('undefer_review_item', { reviewId: review.id }, aliceReview)).undeferred).toBe(true)
    expect((await callJson('undefer_review_item', { reviewId: review.id }, aliceReview)).undeferred).toBe(false)
    expect((await callJson('get_review_queue', {}, aliceReview)).deferred.total).toBe(0)
  })

  it("removes only the caller's own deferral", async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    await callJson('defer_review_item', { reviewId: review.id, untilChanged: true }, aliceReview)
    await callJson('defer_review_item', { reviewId: review.id, untilChanged: true }, bobWrite)

    // Bob cancels his; alice's stays.
    expect((await callJson('undefer_review_item', { reviewId: review.id }, bobWrite)).undeferred).toBe(true)
    expect((await callJson('get_review_queue', {}, aliceReview)).deferred.total).toBe(1)
    const rows = await db.select().from(reviewDeferrals).where(eq(reviewDeferrals.reviewId, review.id))
    expect(rows.map((r) => r.userId)).toEqual([F.alice])

    // Bob, with nothing left of his own, can't reach alice's.
    expect((await callJson('undefer_review_item', { reviewId: review.id }, bobWrite)).undeferred).toBe(false)
    expect((await callJson('get_review_queue', {}, aliceReview)).deferred.total).toBe(1)
  })

  it('refuses a review the caller cannot see, an unknown review, and a read-only key', async () => {
    const { review } = await bobReviewForAlice(bobWrite)
    await callJson('defer_review_item', { reviewId: review.id, untilChanged: true }, aliceReview)

    const carol = (await createApiKey(F.carol, 'carol write', 'write')).plaintext
    const outsider = await call('undefer_review_item', { reviewId: review.id }, carol)
    expect(outsider.isError).toBe(true)
    expect(outsider.text).toContain(NOT_ACCESSIBLE_MESSAGE)
    const unknown = await call('undefer_review_item', { reviewId: 'no-such-review' }, aliceReview)
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain(NOT_ACCESSIBLE_MESSAGE)
    const read = await createApiKey(F.alice, 'read only', 'read')
    const denied = await call('undefer_review_item', { reviewId: review.id }, read.plaintext)
    expect(denied.isError).toBe(true)
    expect(denied.text).toContain('read-only')

    // None of that touched alice's deferral.
    expect((await callJson('get_review_queue', {}, aliceReview)).deferred.total).toBe(1)
  })
})

describe('decision channel (T8)', () => {
  let aliceReview: string
  let bobWrite: string
  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'Jarvis', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('records the channel on a decision and shows it in get_review', async () => {
    const { spec, review } = await bobReviewForAlice(bobWrite)
    await callJson('decide_review', { reviewId: review.id, decision: 'approved', expectedVersion: 1, channel: 'voice' }, aliceReview)
    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: spec.id }, aliceReview)
    const decided = summary.current ?? summary.history[0]
    const alice = decided.participants.find((p: { userId: string }) => p.userId === F.alice)
    expect(alice.decidedViaChannel).toBe('voice')
    expect(decided.decisions[0]).toMatchObject({ decision: 'approved', via: 'agent', viaChannel: 'voice', viaKeyName: 'Jarvis' })
  })

  it('records the channel on an approval and on a comment', async () => {
    const spec = await callJson('create_spec', {
      productId: F.productShared, title: 'Channel spec', body: '# Auth\nBody', specType: 'feature',
    }, bobWrite)
    const approved = await callJson('approve_spec', {
      items: [{ specId: spec.id, expectedVersion: 1 }], channel: 'voice',
    }, aliceReview)
    expect(approved.results[0].approved).toBe(true)
    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: spec.id }, aliceReview)
    const decided = summary.current ?? summary.history[0]
    expect(decided.decisions[0].viaChannel).toBe('voice')

    const comment = await callJson('add_comment', {
      subjectType: 'spec', subjectId: spec.id, body: 'Spoken comment.', channel: 'voice',
    }, aliceReview)
    expect(comment.channel).toBe('voice')
    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: spec.id }, aliceReview)
    expect(threads.find((t: { body: string }) => t.body === 'Spoken comment.').channel).toBe('voice')
  })

  it('leaves the channel null when none is given', async () => {
    const { spec, review } = await bobReviewForAlice(bobWrite)
    await callJson('decide_review', { reviewId: review.id, decision: 'commented', expectedVersion: 1 }, aliceReview)
    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: spec.id }, aliceReview)
    const decided = summary.current ?? summary.history[0]
    expect(decided.decisions[0].viaChannel).toBeNull()
  })
})
