import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { POST } from '@/app/api/mcp/[transport]/route'

// A review-scoped key on the full path: it sees every tool, but only the
// reviewer's sitting is allowed. These tests exercise the real handler and
// SDK, like transport.test.ts. Specs are authored by bob so alice (the review
// key's owner) is a legitimate reviewer of them.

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
  expect(isError, text.slice(0, 200)).toBe(false)
  return JSON.parse(text)
}

/** A spec bob wrote, so alice can review it. */
async function bobSpec(title: string, bobWrite: string) {
  const spec = await callJson('create_spec', {
    productId: F.productShared, title, body: 'Body', specType: 'feature',
  }, bobWrite)
  expect(spec.version).toBe(1)
  return spec.id
}

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(clearTables)

describe('a review-scoped key on the full path', () => {
  let review: { plaintext: string }
  let bobWrite: string

  beforeEach(async () => {
    review = await createApiKey(F.alice, 'review key', 'review')
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('is refused on tools outside its reach, with the tool named', async () => {
    const specId = await bobSpec('Refusal spec', bobWrite)
    const attempts: [string, unknown][] = [
      ['create_spec', { productId: F.productShared, title: 'X', body: 'X', specType: 'feature' }],
      ['delete_code_plan', { id: F.planActive }],
      ['archive_product', { id: F.productShared }],
      ['request_review', { subjectType: 'spec', subjectId: specId }],
      ['record_design_note', { assetId: F.assetApi, title: 'Note', body: 'Why' }],
      ['update_task_status', { id: 'task-1', status: 'done' }],
    ]
    for (const [name, args] of attempts) {
      const { isError, text } = await call(name, args, review.plaintext)
      expect(isError).toBe(true)
      expect(text).toContain(`This API key is review-only: ${name} isn't available to it.`)
    }
  })

  it('reads everything a read key can read', async () => {
    const specId = await bobSpec('Read spec', bobWrite)
    const fetched = await callJson('get_spec', { id: specId }, review.plaintext)
    expect(fetched.body).toBe('Body')
    const queue = await callJson('get_review_queue', {}, review.plaintext)
    expect(queue).toHaveProperty('sections')
  })

  it('keeps canDecide unmasked and masks canRatify in the queue', async () => {
    const specId = await bobSpec('Queue spec', bobWrite)
    await call('request_review', { subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'] }, bobWrite)
    const queue = await callJson('get_review_queue', {}, review.plaintext)
    const rows = 'items' in queue ? queue.items : queue.next
    const mine = rows.find((r: { subjectId: string }) => r.subjectId === specId)
    expect(mine).toBeTruthy()
    expect(mine.canDecide).toBe(true)
    expect(mine.canRatify).toBe(false)
  })

  it('comments on specs and code plans, within its limits', async () => {
    const specId = await bobSpec('Comment spec', bobWrite)
    const added = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Read by voice: this needs a summary section.',
    }, review.plaintext)
    expect(added.body).toContain('summary section')

    const onWorkItem = await call('add_comment', {
      subjectType: 'work_item', subjectId: 'any', body: 'Hi',
    }, review.plaintext)
    expect(onWorkItem.isError).toBe(true)
    expect(onWorkItem.text).toContain('specs and code plans only')

    // A misheard name can't notify a crowd.
    const crowd = await call('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Hi',
      mentionEmails: ['alice@test.local', 'bob@test.local', 'carol@test.local', 'alice@test.local'],
    }, review.plaintext)
    expect(crowd.isError).toBe(true)
    expect(crowd.text).toContain('at most 3 people')

    const long = await call('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'x'.repeat(4001),
    }, review.plaintext)
    expect(long.isError).toBe(true)
    expect(long.text).toContain('at most 4,000 characters')
  })

  it('decides on a review it is part of, but never ratifies', async () => {
    const specId = await bobSpec('Decision spec', bobWrite)
    const opened = await callJson('request_review', {
      subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'],
    }, bobWrite)

    const decided = await callJson('decide_review', {
      reviewId: opened.id, decision: 'approved', expectedVersion: 1,
    }, review.plaintext)
    expect(decided.approvedNow).toBe(true)

    const ratify = await call('decide_review', {
      reviewId: opened.id, decision: 'approved', expectedVersion: 1, ratified: true, ratificationNote: 'Outside',
    }, review.plaintext)
    expect(ratify.isError).toBe(true)
    expect(ratify.text).toContain("Review keys can't ratify")
  })

  it('approves specs in small batches, without activating or ratifying', async () => {
    const specId = await bobSpec('Approval spec', bobWrite)

    const activate = await call('approve_spec', {
      items: [{ specId, expectedVersion: 1 }], activate: true,
    }, review.plaintext)
    expect(activate.isError).toBe(true)
    expect(activate.text).toContain("Review keys can't activate specs")

    const ratify = await call('approve_spec', {
      items: [{ specId, expectedVersion: 1, ratified: true, ratificationNote: 'Outside' }],
    }, review.plaintext)
    expect(ratify.isError).toBe(true)
    expect(ratify.text).toContain("can't ratify")

    const ids: string[] = []
    for (let i = 0; i < 6; i++) ids.push(await bobSpec(`Batch spec ${i}`, bobWrite))
    const batch = await call('approve_spec', {
      items: ids.map((id) => ({ specId: id, expectedVersion: 1 })),
    }, review.plaintext)
    expect(batch.isError).toBe(true)
    expect(batch.text).toContain('at most 5 specs per call')

    const approved = await callJson('approve_spec', {
      items: [{ specId, expectedVersion: 1 }],
    }, review.plaintext)
    expect(approved.results[0].approved).toBe(true)
    expect(approved.results[0].activated).toBe(false)
  })

  it('resolves its own comment threads, or threads on a subject it reviews', async () => {
    const specId = await bobSpec('Resolve spec', bobWrite)

    const mine = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Voice thread',
    }, review.plaintext)
    const resolved = await callJson('resolve_comment', { id: mine.id, resolved: true }, review.plaintext)
    expect(resolved.resolvedAt).toBeTruthy()

    const bobs = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Bob thread',
    }, bobWrite)
    const refused = await call('resolve_comment', { id: bobs.id, resolved: true }, review.plaintext)
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('threads they started, or threads on a subject they review')

    // Once alice reviews the spec, bob's thread there is hers to resolve.
    await call('request_review', { subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'] }, bobWrite)
    const reopened = await callJson('resolve_comment', { id: bobs.id, resolved: false }, review.plaintext)
    expect(reopened.resolvedAt).toBeNull()
  })

  it('manages its own notifications', async () => {
    const specId = await bobSpec('Notify spec', bobWrite)
    await call('request_review', { subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'] }, bobWrite)

    const listed = (await callJson('list_notifications', {}, review.plaintext)).notifications
    expect(listed.length).toBeGreaterThan(0)
    const done = await callJson('mark_notifications_done', { ids: listed.map((n: { id: string }) => n.id) }, review.plaintext)
    expect(done.done).toBe(listed.length)
    const after = await callJson('list_notifications', {}, review.plaintext)
    expect(after.notifications).toEqual([])
  })

  it('get_review reports canDecide true and canRatify false for the owner', async () => {
    const specId = await bobSpec('Viewer spec', bobWrite)
    await call('request_review', { subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'] }, bobWrite)
    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: specId }, review.plaintext)
    expect(summary.viewer.canDecide).toBe(true)
    expect(summary.viewer.canRatify).toBe(false)
  })

  it('still refuses a read-only key, with the read-only message', async () => {
    const read = await createApiKey(F.alice, 'read key', 'read')
    const { isError, text } = await call('add_comment', {
      subjectType: 'spec', subjectId: 'any', body: 'Hi',
    }, read.plaintext)
    expect(isError).toBe(true)
    expect(text).toContain('read-only')
  })
})

describe('a review-scoped key on the voice path', () => {
  it('gets the same allowances through the voice toolset', async () => {
    const { POST: voicePost } = await import('@/app/api/mcp/voice/[transport]/route')
    const review = await createApiKey(F.alice, 'voice review', 'review')
    const bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext

    const fullCall = async (name: string, args: unknown, token: string) => {
      const result = await rpc('tools/call', { name, arguments: args }, token)
      expect(result.isError).not.toBe(true)
      return JSON.parse(result.content[0].text)
    }
    const spec = await fullCall('create_spec', {
      productId: F.productShared, title: 'Voice spec', body: 'Body', specType: 'feature',
    }, bobWrite)

    const voiceCall = async (name: string, args: unknown, token: string) => {
      const response = await voicePost(new NextRequest('http://localhost:3000/api/mcp/voice/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }))
      const body = await response.text()
      const message = response.headers.get('content-type')?.includes('text/event-stream')
        ? JSON.parse(body.split('\n').find((line) => line.startsWith('data: '))!.slice(6))
        : JSON.parse(body)
      expect(message.error).toBeUndefined()
      return message.result
    }

    // The reviewer's sitting works through the voice toolset.
    const commented = await voiceCall('add_comment', {
      subjectType: 'spec', subjectId: spec.id, body: 'Voice path comment',
    }, review.plaintext)
    expect(commented.isError).not.toBe(true)
    const queue = await voiceCall('get_review_queue', {}, review.plaintext)
    expect(queue.isError).not.toBe(true)
  })
})
