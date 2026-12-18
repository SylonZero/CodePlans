import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { POST } from '@/app/api/mcp/[transport]/route'

// Review lenses on decisions and comments (T10), and pattern decisions —
// review comments on a spec, filed to an asset's record by a write key (T9).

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

const KENT_BECK = { id: 'kent-beck-augmented-coding', name: 'Kent Beck, augmented coding', sourceUrl: 'https://example.test/augmented.md', commit: 'abc1234' }

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(clearTables)

describe('review lens (T10)', () => {
  let aliceReview: string
  let bobWrite: string
  let specId: string

  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'Jarvis', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
    const spec = await callJson('create_spec', {
      productId: F.productShared, title: 'Auth spec', body: '# Auth\nBody', specType: 'feature',
    }, bobWrite)
    specId = spec.id
  })

  it('records the lens on a comment and shows it in list_comments', async () => {
    const added = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'This abstraction is premature.', channel: 'voice', lens: KENT_BECK,
    }, aliceReview)
    expect(added.lens).toEqual(KENT_BECK)
    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: specId }, aliceReview)
    const thread = threads.find((t: { body: string }) => t.body === 'This abstraction is premature.')
    expect(thread.lens).toEqual(KENT_BECK)
    expect(thread.channel).toBe('voice')
  })

  it('records the lens on a decision and shows it in get_review', async () => {
    const review = await callJson('request_review', {
      subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'],
    }, bobWrite)
    await callJson('decide_review', {
      reviewId: review.id, decision: 'changes_requested', note: 'Tighten the rollout section.', expectedVersion: 1,
      channel: 'voice', lens: KENT_BECK,
    }, aliceReview)

    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: specId }, aliceReview)
    const alice = summary.current.participants.find((p: { userId: string }) => p.userId === F.alice)
    expect(alice.decidedViaLens).toEqual(KENT_BECK)
    expect(alice.decidedViaChannel).toBe('voice')
    const decision = summary.current.decisions[0]
    expect(decision.viaLens).toEqual(KENT_BECK)
    // The note attached to the decision carries the lens too.
    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: specId }, aliceReview)
    expect(threads.find((t: { body: string }) => t.body === 'Tighten the rollout section.').lens).toEqual(KENT_BECK)
  })

  it('keeps the lens optional and validates its shape', async () => {
    const plain = await callJson('add_comment', { subjectType: 'spec', subjectId: specId, body: 'No lens.' }, aliceReview)
    expect(plain.lens).toBeNull()
    const bad = await call('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Bad lens.', lens: { id: 'x' },
    }, aliceReview)
    expect(bad.isError).toBe(true)
  })
})

describe('pattern decisions (T9)', () => {
  let aliceReview: string
  let bobWrite: string
  let specId: string

  beforeEach(async () => {
    aliceReview = (await createApiKey(F.alice, 'Jarvis', 'review')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
    const spec = await callJson('create_spec', {
      productId: F.productShared, title: 'Billing spec', body: '# Billing\nBody', specType: 'feature',
    }, bobWrite)
    specId = spec.id
  })

  it('records a pattern decision as a comment on the spec, from a review key', async () => {
    const pattern = {
      patternId: 'strategy', patternName: 'Strategy', sourceUrl: 'https://example.test/patterns/strategy',
      decision: 'considered', reason: 'Pricing rules vary by region; a strategy could hold them.',
    }
    const added = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Consider a Strategy here.', channel: 'voice', lens: KENT_BECK, pattern,
    }, aliceReview)
    expect(added.pattern).toEqual(pattern)
    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: specId }, aliceReview)
    expect(threads.find((t: { body: string }) => t.body === 'Consider a Strategy here.').pattern).toEqual(pattern)
  })

  it('refuses a pattern comment off a spec, and on a reply', async () => {
    const pattern = { patternId: 'strategy', patternName: 'Strategy', decision: 'adopted', reason: 'Fits.' }
    const { addComment } = await import('@/lib/db/comments')
    const { createWorkItem } = await import('@/lib/db/mutations')
    const item = await createWorkItem({ productId: F.productShared, type: 'bug', title: 'W', description: '', severity: 'low', tags: [] } as never, F.bob)
    await expect(addComment({ subjectType: 'work_item', subjectId: item.id, body: 'x', pattern, mentions: [] } as never, { id: F.bob, kind: 'agent' }))
      .rejects.toThrow('Pattern decisions are comments on a spec')
    const thread = await callJson('add_comment', { subjectType: 'spec', subjectId: specId, body: 'Top.' }, aliceReview)
    const reply = await call('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Reply.', parentId: thread.id, pattern,
    }, aliceReview)
    expect(reply.isError).toBe(true)
    expect(reply.text).toContain('top-level')
  })

  it('files pattern decisions on the asset record through record_design_note (write key only)', async () => {
    const aliceWrite = (await createApiKey(F.alice, 'alice write', 'write')).plaintext
    const base = { patternId: 'strategy', patternName: 'Strategy', sourceUrl: 'https://example.test/patterns/strategy', specId, specVersion: 1 }
    await callJson('record_design_note', {
      assetId: F.assetApi, title: 'Billing design', body: 'First pass.',
      pattern: { ...base, decision: 'considered', reason: 'Looked at it.' },
    }, aliceWrite)
    // Distinct timestamps: design-note timestamps are second-precision, and "latest" is by createdAt.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await callJson('record_design_note', {
      assetId: F.assetApi, title: 'Billing design, revised', body: 'Second pass.',
      pattern: { ...base, decision: 'adopted', reason: 'Pricing rules differ by region.' },
    }, aliceWrite)
    await callJson('record_design_note', {
      assetId: F.assetApi, title: 'Billing cache', body: 'Cache note.',
      pattern: { patternId: 'cache-aside', patternName: 'Cache-aside', decision: 'rejected', reason: 'Reads are rare.' },
    }, aliceWrite)

    const record = await callJson('get_asset_record', { assetId: F.assetApi }, aliceWrite)
    expect(record.patterns).toHaveLength(2)
    const strategy = record.patterns.find((p: { patternId: string }) => p.patternId === 'strategy')
    expect(strategy).toMatchObject({ patternName: 'Strategy', decision: 'adopted', reason: 'Pricing rules differ by region.', specId, specVersion: 1 })
    expect(record.patterns.find((p: { patternId: string }) => p.patternId === 'cache-aside')).toMatchObject({ decision: 'rejected' })

    // The full trail stays in the history: every pattern note, not just the latest.
    const history = await callJson('get_asset_history', { assetId: F.assetApi }, aliceWrite)
    const patternNotes = history.filter((e: { kind: string; pattern?: unknown }) => e.kind === 'design_note' && e.pattern)
    expect(patternNotes).toHaveLength(3)
    expect(patternNotes.filter((e: { pattern: { patternId: string } }) => e.pattern.patternId === 'strategy').map((e: { pattern: { decision: string } }) => e.pattern.decision).sort())
      .toEqual(['adopted', 'considered'])
  })

  it('refuses record_design_note for a review key, and an incomplete pattern block', async () => {
    const refused = await call('record_design_note', {
      assetId: F.assetApi, title: 'x', pattern: { patternId: 'p', patternName: 'P', decision: 'adopted', reason: 'r' },
    }, aliceReview)
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('review-only: record_design_note')

    const aliceWrite = (await createApiKey(F.alice, 'alice write', 'write')).plaintext
    const incomplete = await call('record_design_note', {
      assetId: F.assetApi, title: 'x', pattern: { patternId: 'p', patternName: 'P', decision: 'adopted' },
    }, aliceWrite)
    expect(incomplete.isError).toBe(true)
  })
})
