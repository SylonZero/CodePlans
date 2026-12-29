import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { POST } from '@/app/api/mcp/[transport]/route'

// get_spec_outline, get_spec_section, diff_spec and section-anchored comments,
// through the real handler and SDK.

const V1 = `# Auth spec
What this covers.

## Context
Why we need it.

### Constraints
No downtime.

## Auth
Old auth text.

## Rollout
Ship it.`

const V2 = `# Auth spec
What this covers.

## Context
Why we need it.

### Constraints
No downtime.

## Auth
New auth text.
Extra line.

## Rollout
Ship it safely.`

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

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEachClear()

function afterEachClear() {
  afterEach(clearTables)
}

describe('spec outline and section reads', () => {
  let bobWrite: string
  let aliceReview: string
  let specId: string

  beforeEach(async () => {
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    const spec = await callJson('create_spec', {
      productId: F.productShared, title: 'Auth spec', body: V1, specType: 'feature',
    }, bobWrite)
    specId = spec.id
  })

  it('walks a spec section by section through the outline', async () => {
    const outline = await callJson('get_spec_outline', { id: specId }, aliceReview)
    expect(outline.version).toBe(1)
    expect(outline.sections.map((s: { slug: string }) => s.slug)).toEqual(['auth-spec', 'context', 'constraints', 'auth', 'rollout'])
    expect(outline.sections.map((s: { level: number }) => s.level)).toEqual([1, 2, 3, 2, 2])
    const context = outline.sections.find((s: { slug: string }) => s.slug === 'context')
    expect(context.openComments).toBe(0)
    expect(context.lineCount).toBeGreaterThan(3)
  })

  it('reads one section, through its subsections, ending at the next heading of the same or a higher level', async () => {
    const section = await callJson('get_spec_section', { id: specId, slug: 'context' }, aliceReview)
    expect(section.heading).toBe('Context')
    expect(section.text).toContain('### Constraints')
    expect(section.text).toContain('No downtime.')
    expect(section.text).not.toContain('## Auth')
    expect(section.comments).toEqual([])

    const leaf = await callJson('get_spec_section', { id: specId, slug: 'rollout' }, aliceReview)
    expect(leaf.text).toContain('Ship it.')
    expect(leaf.text).not.toContain('Extra')
  })

  it('names the known sections when a slug is unknown', async () => {
    const { isError, text } = await call('get_spec_section', { id: specId, slug: 'nope' }, aliceReview)
    expect(isError).toBe(true)
    expect(text).toContain('No section "nope"')
    expect(text).toContain('auth, rollout')
  })

  it('anchors a comment to a section by slug and counts it as open on the outline', async () => {
    const added = await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'Tighten this section.',
      anchor: { section: 'auth' },
    }, aliceReview)
    expect(added.anchor).toEqual({ section: 'auth' })

    const outline = await callJson('get_spec_outline', { id: specId }, aliceReview)
    expect(outline.sections.find((s: { slug: string }) => s.slug === 'auth').openComments).toBe(1)
    expect(outline.sections.find((s: { slug: string }) => s.slug === 'context').openComments).toBe(0)

    const section = await callJson('get_spec_section', { id: specId, slug: 'auth' }, aliceReview)
    expect(section.comments).toHaveLength(1)
    expect(section.comments[0].body).toBe('Tighten this section.')

    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: specId }, aliceReview)
    expect(threads[0].anchorStatus).toBe('anchored')
  })

  it('counts a quote-anchored comment on the deepest section containing the quote', async () => {
    await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'No downtime?',
      anchor: { quote: 'No downtime.' },
    }, aliceReview)
    const outline = await callJson('get_spec_outline', { id: specId }, aliceReview)
    expect(outline.sections.find((s: { slug: string }) => s.slug === 'constraints').openComments).toBe(1)
    expect(outline.sections.find((s: { slug: string }) => s.slug === 'context').openComments).toBe(0)
  })

  it('marks a section anchor outdated when its heading disappears', async () => {
    await callJson('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'About rollout', anchor: { section: 'rollout' },
    }, aliceReview)
    const renamed = V1.replace('## Rollout', '## Launch')
    await callJson('update_spec', { id: specId, body: renamed, expectedVersion: 1 }, bobWrite)
    const threads = await callJson('list_comments', { subjectType: 'spec', subjectId: specId }, aliceReview)
    const thread = threads.find((t: { body: string }) => t.body === 'About rollout')
    expect(thread.anchorStatus).toBe('outdated')
  })

  it('rejects an anchor with neither a quote nor a section', async () => {
    const { isError } = await call('add_comment', {
      subjectType: 'spec', subjectId: specId, body: 'No anchor', anchor: {},
    }, aliceReview)
    expect(isError).toBe(true)
  })
})

describe('whoami', () => {
  it('answers any valid key through the real server', async () => {
    const token = (await createApiKey(F.bob, 'bob read', 'read')).plaintext
    expect(await callJson('whoami', {}, token)).toEqual({ id: F.bob, email: 'bob@test.local', name: 'Bob', scope: 'read' })
    expect((await request({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } })).status).toBe(401)
  })
})

describe('update_spec_section', () => {
  let bobWrite: string
  let specId: string

  beforeEach(async () => {
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
    specId = (await callJson('create_spec', { productId: F.productShared, title: 'Auth spec', body: V1, specType: 'feature' }, bobWrite)).id
  })
  const edit = (args: object, token = bobWrite) => call('update_spec_section', { id: specId, slug: 'auth', text: '## Auth\nNew auth text.', expectedVersion: 1, ...args }, token)
  const body = async () => (await callJson('get_spec', { id: specId }, bobWrite)).body as string

  it('replaces one section and leaves the rest exactly as it was', async () => {
    const { text } = await edit({ changeSummary: 'New auth' })
    expect(JSON.parse(text)).toEqual({ specId, title: 'Auth spec', status: 'draft', version: 2, previousVersion: 1, slug: 'auth', heading: 'Auth' })
    expect(await body()).toBe(V1.replace('Old auth text.', 'New auth text.'))
    const [latest] = await callJson('list_spec_revisions', { id: specId }, bobWrite)
    expect(latest).toMatchObject({ version: 2, changeSummary: 'New auth' })
  })

  it('adds a section after another one, subsections included', async () => {
    const { text } = await edit({ slug: 'context', mode: 'insert_after', text: '## Goals\nFast.' })
    expect(JSON.parse(text)).toMatchObject({ version: 2, slug: 'goals' })
    expect(await body()).toBe(V1.replace('No downtime.\n', 'No downtime.\n\n## Goals\nFast.\n'))
  })

  it('refuses a stale version, an unknown section, and text without the right heading', async () => {
    for (const [args, message] of [
      [{ expectedVersion: 2 }, 'now at version 1'], [{ slug: 'nope' }, 'No section "nope"'],
      [{ text: 'New auth text.' }, 'start with its own heading'], [{ text: '# Auth\nText' }, 'Keep that level'],
    ] as const) {
      const { isError, text } = await edit(args)
      expect(isError).toBe(true)
      expect(text).toContain(message)
    }
    expect(await body()).toBe(V1)
  })

  it('refuses people without access and keys that only read', async () => {
    const carol = (await createApiKey(F.carol, 'carol', 'write')).plaintext
    const read = (await createApiKey(F.bob, 'bob read', 'read')).plaintext
    for (const token of [carol, read]) expect((await edit({}, token)).isError).toBe(true)
    expect(await body()).toBe(V1)
  })
})

describe('diff_spec', () => {
  let bobWrite: string
  let aliceReview: string
  let specId: string

  beforeEach(async () => {
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
    aliceReview = (await createApiKey(F.alice, 'alice review', 'review')).plaintext
    const spec = await callJson('create_spec', {
      productId: F.productShared, title: 'Auth spec', body: V1, specType: 'feature',
    }, bobWrite)
    specId = spec.id
  })

  /** Bob asks alice to review; alice decides through the review key. */
  async function aliceDecides(decision: 'approved' | 'commented', version: number) {
    const opened = await callJson('request_review', {
      subjectType: 'spec', subjectId: specId, reviewerEmails: ['alice@test.local'],
    }, bobWrite)
    await callJson('decide_review', { reviewId: opened.id, decision, expectedVersion: version }, aliceReview)
  }

  it('defaults fromVersion to the version the key owner last approved and toVersion to current', async () => {
    await aliceDecides('approved', 1)
    await callJson('update_spec', { id: specId, body: V2, expectedVersion: 1 }, bobWrite)

    const diff = await callJson('diff_spec', { id: specId }, aliceReview)
    expect(diff).toMatchObject({ fromVersion: 1, toVersion: 2, currentVersion: 2, truncated: false })
    const bySlug = Object.fromEntries(diff.sections.map((s: { slug: string }) => [s.slug, s]))
    expect(bySlug.auth).toMatchObject({ heading: 'Auth', change: 'changed', linesAdded: 2, linesRemoved: 1 })
    expect(bySlug.rollout).toMatchObject({ heading: 'Rollout', change: 'changed', linesAdded: 1, linesRemoved: 1 })
    expect(bySlug.context).toMatchObject({ change: 'unchanged', linesAdded: 0, linesRemoved: 0 })
    expect(diff.hunks.map((h: { slug: string }) => h.slug)).toEqual(['auth', 'rollout'])
    expect(diff.hunks[0].lines).toEqual([
      { kind: 'del', text: 'Old auth text.' },
      { kind: 'add', text: 'New auth text.' },
      { kind: 'add', text: 'Extra line.' },
    ])
  })

  it('reports a section that was removed and one that was added', async () => {
    const before = `${V1}\n\n## Legacy\nOld way.`
    const after = `${V2}\n\n## Monitoring\nWatch it.`
    await callJson('update_spec', { id: specId, body: before, expectedVersion: 1 }, bobWrite)
    await callJson('update_spec', { id: specId, body: after, expectedVersion: 2 }, bobWrite)

    const diff = await callJson('diff_spec', { id: specId, fromVersion: 2 }, aliceReview)
    const bySlug = Object.fromEntries(diff.sections.map((s: { slug: string }) => [s.slug, s]))
    expect(bySlug.legacy).toMatchObject({ change: 'removed', linesAdded: 0 })
    expect(bySlug.monitoring).toMatchObject({ change: 'added', linesRemoved: 0 })
  })

  it('falls back to the last version decided on when nothing was approved', async () => {
    await aliceDecides('commented', 1)
    await callJson('update_spec', { id: specId, body: V2, expectedVersion: 1 }, bobWrite)
    const diff = await callJson('diff_spec', { id: specId }, aliceReview)
    expect(diff.fromVersion).toBe(1)
    expect(diff.toVersion).toBe(2)
  })

  it('compares any two retained versions, and reports no change between a version and itself', async () => {
    await callJson('update_spec', { id: specId, body: V2, expectedVersion: 1 }, bobWrite)
    const same = await callJson('diff_spec', { id: specId, fromVersion: 1, toVersion: 1 }, aliceReview)
    expect(same.sections.every((s: { change: string }) => s.change === 'unchanged')).toBe(true)
    expect(same.hunks).toEqual([])
  })

  it('errors when there is no version to compare from', async () => {
    const { isError, text } = await call('diff_spec', { id: specId }, aliceReview)
    expect(isError).toBe(true)
    expect(text).toContain('pass fromVersion')
  })

  it('errors when a version predates retained history', async () => {
    const { isError, text } = await call('diff_spec', { id: specId, fromVersion: 99 }, aliceReview)
    expect(isError).toBe(true)
    expect(text).toContain('Version 99 of this spec was not retained')
  })

  it('reads an older version by pinning it on the outline and section tools', async () => {
    await callJson('update_spec', { id: specId, body: V2, expectedVersion: 1 }, bobWrite)
    const old = await callJson('get_spec_section', { id: specId, slug: 'auth', version: 1 }, aliceReview)
    expect(old.text).toContain('Old auth text.')
    expect(old.version).toBe(1)
    expect(old.currentVersion).toBe(2)
    const outline = await callJson('get_spec_outline', { id: specId, version: 1 }, aliceReview)
    expect(outline.sections.map((s: { slug: string }) => s.slug)).toEqual(['auth-spec', 'context', 'constraints', 'auth', 'rollout'])
  })
})
