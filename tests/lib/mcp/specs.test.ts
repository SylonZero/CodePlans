import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createSpec } from '@/lib/db/specs'
import { db } from '@/lib/db'
import { workItems } from '@/lib/db/schema.sqlite'
const { registered } = vi.hoisted(() => ({ registered: new Map<string, (...args: any[]) => Promise<any>>() }))
vi.mock('mcp-handler', () => ({
  createMcpHandler: (register: (server: any) => void) => {
    register({ tool: (name: string, _description: string, _schema: unknown, handler: (...args: any[]) => Promise<any>) => registered.set(name, handler) })
    return () => {}
  },
  withMcpAuth: (handler: unknown) => handler,
}))
beforeAll(async () => { await runMigrations(); await import('@/app/api/mcp/[transport]/route') })
beforeEach(seedFixtures)
afterEach(clearTables)
const extra = (userId: string, write = true) => ({ authInfo: { scopes: write ? ['read', 'write'] : ['read'], extra: { userId } } })
const call = (tool: string, data: unknown, user = F.alice as string, write = true) => registered.get(tool)!(data, extra(user, write))
const unpack = (result: any) => JSON.parse(result.content[0].text)

describe('native spec MCP tools', () => {
  it('registers the complete surface and requires write scope', async () => {
    const input = { productId: F.productShared, title: 'Spec', body: 'Body', specType: 'feature' }
    for (const tool of ['create_spec', 'update_spec', 'supersede_spec', 'link_spec', 'unlink_spec', 'get_spec', 'list_specs']) expect(registered.has(tool)).toBe(true)
    await expect(call('create_spec', input, F.alice, false)).rejects.toThrow('read-only')
    const spec = unpack(await call('create_spec', input))
    expect(spec).toMatchObject({ version: 1, authorType: 'agent' })
    await expect(call('update_spec', { id: spec.id, body: 'Changed' }, F.alice, false)).rejects.toThrow('read-only')
    await expect(call('link_spec', { specId: spec.id, targetType: 'asset', targetId: F.assetApi }, F.alice, false)).rejects.toThrow('read-only')
    await expect(call('get_spec', { id: spec.id }, F.carol)).rejects.toThrow('accessible')
    expect(unpack(await call('list_specs', {}, F.carol))).toMatchObject({ items: [], total: 0, nextCursor: null })
    expect(unpack(await call('get_spec', { id: spec.id }, F.alice, false))).toMatchObject({ body: 'Body' })
  })
  it('guards graduation access and records separate note revisions', async () => {
    await (db as any).insert(workItems).values({ id: 'mcp-item', productId: F.productShared, assetId: F.assetApi, title: 'Feature', type: 'feature', status: 'resolved' })
    await expect(call('graduate_work_item', { workItemId: 'mcp-item' }, F.carol)).rejects.toThrow('accessible')
    const spec = await createSpec({ productId: F.productShared, title: 'MCP spec', body: 'first', specType: 'feature' }, F.alice)
    await call('link_spec', { specId: spec.id, targetType: 'work_item', targetId: 'mcp-item' })
    const note = unpack(await call('record_design_note', { assetId: F.assetApi, title: 'Change', revisesSpecId: spec.id, revisedSpecBody: 'second', expectedSpecVersion: 1 }))
    expect(note.specEventId).toBeTruthy()
    const proposed = unpack(await call('graduate_work_item', { workItemId: 'mcp-item' }))
    expect(proposed).toMatchObject({ outcome: 'filed', kind: 'add' })
    expect(unpack(await call('get_asset_record', { assetId: F.assetApi }))).toMatchObject({ capabilities: [], pendingProposalCount: 1 })
    await call('decide_record_proposals', { decisions: [{ proposalId: proposed.proposalId, decision: 'accept' }] })
    expect(unpack(await call('get_asset_record', { assetId: F.assetApi })).capabilities[0]).toMatchObject({ sourceSpecId: spec.id, sourceSpecVersion: 2 })
  })
})

describe('MCP write authorization', () => {
  const DAVE = 'user-dave-mcp'
  beforeEach(async () => {
    const { users, organizationMembers } = await import('@/lib/db/schema.sqlite')
    await (db as any).insert(users).values({ id: DAVE, email: 'dave-mcp@test.local', name: 'Dave', billingTier: 'free', role: 'viewer', organizationId: F.org, featureFlags: {} })
    await (db as any).insert(organizationMembers).values({ id: 'member-dave-mcp', organizationId: F.org, userId: DAVE, role: 'viewer', joinedAt: new Date() })
  })

  it('blocks a viewer holding a write-scoped key from changing product data', async () => {
    await expect(call('create_asset', { productId: F.productShared, name: 'X', type: 'service', description: '', tags: [] }, DAVE)).rejects.toThrow('view-only')
    await expect(call('update_task_status', { id: F.task1, status: 'done' }, DAVE)).rejects.toThrow('view-only')
    await expect(call('create_product', { name: 'Viewer product', description: '', tags: [] }, DAVE)).resolves.toMatchObject({ content: [{ text: expect.stringContaining('view-only') }] })
  })

  it('lets an editor write and hides other products entirely', async () => {
    const task = unpack(await call('update_task_status', { id: F.task1, status: 'done' }, F.bob))
    expect(task).toMatchObject({ status: 'done' })
    await expect(call('update_task_status', { id: F.task1, status: 'done' }, F.carol)).rejects.toThrow('not accessible')
  })
})

describe('MCP comments and reviews', () => {
  it('lets an agent comment, request a review and read it', async () => {
    const spec = unpack(await call('create_spec', { productId: F.productShared, title: 'Agent spec', body: 'Body text here', specType: 'api' }))
    const comment = unpack(await call('add_comment', { subjectType: 'spec', subjectId: spec.id, body: 'Please check @Bob', kind: 'question', anchor: { quote: 'Body text' }, mentionEmails: ['bob@test.local'] }))
    expect(comment).toMatchObject({ authorType: 'agent', kind: 'question', mentions: ['user-bob'] })
    const threads = unpack(await call('list_comments', { subjectType: 'spec', subjectId: spec.id }, F.bob))
    expect(threads[0]).toMatchObject({ anchorStatus: 'anchored', authorName: 'Alice' })
    expect(unpack(await call('resolve_comment', { id: comment.id, resolved: true }))).toMatchObject({ resolvedById: F.alice })

    const review = unpack(await call('request_review', { subjectType: 'spec', subjectId: spec.id, reviewerEmails: ['bob@test.local'] }))
    expect(review).toMatchObject({ state: 'open', requestedByKind: 'agent' })
    const summary = unpack(await call('get_review', { subjectType: 'spec', subjectId: spec.id }))
    expect(summary.current.participants).toEqual([expect.objectContaining({ name: 'Bob', decision: 'pending' })])
    expect(summary).not.toHaveProperty('audience')
    expect(summary.viewer).toMatchObject({ canDecide: false, canRatify: true })
    expect(unpack(await call('list_reviews', { awaitingMe: true }, F.bob)).map((r: any) => r.subjectTitle)).toEqual(['Agent spec'])
    await expect(call('add_comment', { subjectType: 'spec', subjectId: spec.id, body: 'x' }, F.alice, false)).rejects.toThrow('read-only')
  })
})

describe('MCP my work', () => {
  it('returns the key owner\'s inbox and lets them clear notifications', async () => {
    const { requestReview } = await import('@/lib/db/reviews')
    const spec = unpack(await call('create_spec', { productId: F.productShared, title: 'Queue spec', body: 'b', specType: 'api' }))
    await requestReview({ subjectType: 'spec', subjectId: spec.id, reviewers: [{ userId: F.bob }] }, { id: F.alice })
    await call('add_comment', { subjectType: 'spec', subjectId: spec.id, body: 'ping @Bob', mentionEmails: ['bob@test.local'] })
    const work = unpack(await call('get_my_work', {}, F.bob))
    expect(work.needsYou.map((i: any) => i.verb)).toEqual(expect.arrayContaining(['Review', 'Reply']))
    const listed = unpack(await call('list_notifications', {}, F.bob))
    const notes = listed.notifications
    expect(listed.checkedAt).toBeTruthy()
    expect(notes.map((n: any) => n.eventType)).toEqual(expect.arrayContaining(['review.requested', 'comment.mention']))
    await call('mark_notifications_done', { ids: notes.map((n: any) => n.id) }, F.bob)
    expect(unpack(await call('list_notifications', {}, F.bob)).notifications).toEqual([])
  })
})

describe('MCP review decisions', () => {
  const ERIN = 'user-erin-mcp'
  beforeEach(async () => {
    const { users, organizationMembers } = await import('@/lib/db/schema.sqlite')
    await (db as any).insert(users).values({ id: ERIN, email: 'erin-mcp@test.local', name: 'Erin', billingTier: 'free', role: 'editor', organizationId: F.org, featureFlags: {} })
    await (db as any).insert(organizationMembers).values({ id: 'm-erin-mcp', organizationId: F.org, userId: ERIN, role: 'editor', joinedAt: new Date() })
  })
  /** As the route passes it: the key's owner, scopes, and the key that carried the call. */
  const withKey = async (userId: string, scope: 'read' | 'write' = 'write') => {
    const { createApiKey } = await import('@/lib/mcp/auth')
    const key = await createApiKey(userId, 'laptop-claude', scope)
    return { authInfo: { scopes: scope === 'write' ? ['read', 'write'] : ['read'], extra: { userId, keyId: key.id, keyName: 'laptop-claude', keyPrefix: key.keyPrefix } } }
  }
  const run = async (tool: string, data: unknown, extra: unknown) => unpack(await registered.get(tool)!(data, extra))

  it('records the key owner\'s decision with the key, version-pinned, and a read key can see the queue but not decide', async () => {
    const spec = await createSpec({ productId: F.productShared, title: 'Review me', body: 'b', specType: 'api' }, F.alice)
    const review = unpack(await call('request_review', { subjectType: 'spec', subjectId: spec.id, reviewerEmails: ['erin-mcp@test.local'] }))
    const readKey = await withKey(ERIN, 'read')
    const queue = await run('get_review_queue', {}, readKey)
    expect(queue.next[0]).toMatchObject({ key: `review:${review.id}`, canDecide: false })
    expect(queue.next[0].note).toContain('read-only')
    await expect(registered.get('decide_review')!({ reviewId: review.id, decision: 'approved', expectedVersion: 1 }, readKey)).rejects.toThrow('read-only')

    const writeKey = await withKey(ERIN)
    expect((await run('get_review_queue', {}, writeKey)).next[0]).toMatchObject({ canDecide: true, section: 'requested' })
    const decided = await run('decide_review', { reviewId: review.id, decision: 'approved', expectedVersion: 1 }, writeKey)
    expect(decided).toMatchObject({ reviewId: review.id, state: 'approved', approvedNow: true, canActivate: true })
    const summary = unpack(await call('get_review', { subjectType: 'spec', subjectId: spec.id }))
    expect(summary.history[0].participants[0]).toMatchObject({ name: 'Erin', decidedVia: 'agent', decidedViaKeyName: 'laptop-claude', ratified: false })
    expect(summary.history[0].decisions).toEqual([expect.objectContaining({ via: 'agent', decision: 'approved', version: 1 })])
    const listed = unpack(await call('list_specs', { reviewState: ['approved'] }))
    expect(listed.items).toEqual([expect.objectContaining({ id: spec.id, approvedNow: true, agentInvolved: true, deliveryState: 'not_started', plans: { draft: 0, active: 0, completed: 0 } })])
    expect(listed.items[0]).not.toHaveProperty('body')
  })

  it('approves and activates a batch per item, and manages reviewers with provenance', async () => {
    const ok = await createSpec({ productId: F.productShared, title: 'Batch A', body: 'a', specType: 'api' }, ERIN)
    const own = await createSpec({ productId: F.productShared, title: 'Batch B', body: 'b', specType: 'api' }, F.alice)
    const key = await withKey(F.alice)
    const { results } = await run('approve_spec', { items: [{ specId: ok.id, expectedVersion: 1 }, { specId: own.id, expectedVersion: 1 }], activate: true }, key)
    expect(results[0]).toMatchObject({ specId: ok.id, approved: true, activated: true, error: null })
    expect(results[1]).toMatchObject({ specId: own.id, approved: false, activated: false })
    expect(results[1].error).toContain('someone else')
    await expect(registered.get('approve_spec')!({ items: [{ specId: ok.id, expectedVersion: 1 }] }, extra(F.alice, false))).rejects.toThrow('read-only')

    const review = unpack(await call('request_review', { subjectType: 'spec', subjectId: own.id, reviewerEmails: ['bob@test.local'] }))
    expect(await run('add_reviewers', { reviewId: review.id, reviewers: [{ email: 'erin-mcp@test.local' }] }, key)).toEqual({ added: [ERIN] })
    expect(await run('remove_reviewer', { reviewId: review.id, email: 'erin-mcp@test.local' }, key)).toEqual({ removed: ERIN })
    expect(await run('withdraw_review', { reviewId: review.id }, key)).toMatchObject({ state: 'withdrawn' })
    const withdrawn = unpack(await call('get_review', { subjectType: 'spec', subjectId: own.id }))
    expect(withdrawn.history[0]).toMatchObject({ closedVia: 'agent', requestedVia: 'agent', agentInvolved: true })
  })
})
