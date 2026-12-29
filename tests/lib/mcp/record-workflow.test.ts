// Tools for the steps of the record workflow: reading a product's record,
// knowing who is who, cancelling a plan, and correcting a release's assets.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { db } from '@/lib/db'
import { assetCapabilities, assets, organizationMembers, users, workItems } from '@/lib/db/schema.sqlite'
const { registered } = vi.hoisted(() => ({ registered: new Map<string, { schema: any; handler: (...args: any[]) => Promise<any> }>() }))
vi.mock('mcp-handler', () => ({
  createMcpHandler: (register: (server: any) => void) => {
    register({ tool: (name: string, _description: string, schema: unknown, handler: (...args: any[]) => Promise<any>) => registered.set(name, { schema, handler }) })
    return () => {}
  },
  withMcpAuth: (handler: unknown) => handler,
}))
const d = db as any
beforeAll(async () => { await runMigrations(); await import('@/app/api/mcp/[transport]/route') })
beforeEach(seedFixtures)
afterEach(clearTables)

/** Calls a tool with its defaults filled in, as the SDK does. */
const run = async (tool: string, data: Record<string, unknown> = {}, user = F.alice as string, scopes = ['read', 'write']) => {
  const { schema, handler } = registered.get(tool)!
  const args = Object.fromEntries(Object.entries(schema).map(([key, type]: [string, any]) => [key, type.parse(data[key])]).filter(([, v]) => v !== undefined))
  return JSON.parse((await handler(args, { authInfo: { scopes, extra: { userId: user } } })).content[0].text)
}
const item = async (id: string, over: object = {}) => {
  await d.insert(workItems).values({ id, productId: F.productShared, assetId: F.assetApi, title: id, type: 'feature', status: 'resolved', ...over })
  return id
}
const accept = async (changes: object[], assetId = F.assetApi as string) => {
  const { results } = await run('propose_record_changes', { assetId, changes })
  return (await run('decide_record_proposals', { decisions: results.map((r: any) => ({ proposalId: r.proposalId, decision: 'accept' })) })).results
}

describe('get_product_record', () => {
  it('lists every asset with its core features and what needs attention', async () => {
    await accept([
      { kind: 'add', workItemIds: [await item('exports')], title: 'Exports to CSV', area: 'Export' },
      { kind: 'add', title: 'Rate limits', evidence: { commit: 'abc1234', files: ['src/limit.ts'] } },
    ])
    await item('unrecorded'); await item('waiting'); await item('plain-bug', { type: 'bug', status: 'open' }); await item('debt', { type: 'tech_debt', status: 'planned' })
    await item('closed-bug', { type: 'bug' })
    await run('propose_record_changes', { assetId: F.assetApi, changes: [{ kind: 'add', workItemIds: ['waiting'] }] })

    const record = await run('get_product_record', { productId: F.productShared })
    expect(record.product.id).toBe(F.productShared)
    const api = record.assets.find((a: any) => a.id === F.assetApi)
    expect(api).toMatchObject({
      coreFeatures: [{ title: 'Exports to CSV', area: 'Export', check: 'never_checked' }, { title: 'Rate limits', check: 'checked' }],
      checkedCommits: ['abc1234'], unrecordedCount: 1, pendingProposalCount: 1, openIssueCount: 1, openDebtCount: 1,
    })
    expect(record.assets.find((a: any) => a.id === F.assetDb)).toMatchObject({ coreFeatures: [], checkedCommits: [], unrecordedCount: 0, pendingProposalCount: 0 })
    // The same item counts as the full record's candidates.
    expect((await run('get_asset_record', { assetId: F.assetApi })).candidates).toHaveLength(api.unrecordedCount)
  })

  it('shows a feature edited after its check, and leaves out removed features and archived assets', async () => {
    const [checked, gone] = await accept([
      { kind: 'add', title: 'Search', evidence: { commit: 'abc1234' } }, { kind: 'add', title: 'Old', evidence: { commit: 'abc1234' } },
    ])
    await accept([{ kind: 'remove', capabilityId: gone.capabilityId, summary: 'Gone', evidence: { commit: 'def5678' } }])
    const { updateCapability } = await import('@/lib/db/mutations')
    await updateCapability(checked.capabilityId, { description: 'Edited by hand' }, { id: F.alice, kind: 'user' })
    // Timestamps are kept to the second, so move the edit past the check.
    await d.update(assetCapabilities).set({ updatedAt: new Date(Date.now() + 60_000) }).where(eq(assetCapabilities.id, checked.capabilityId))
    await d.update(assets).set({ archivedAt: new Date() }).where(eq(assets.id, F.assetDb))
    const { assets: rows } = await run('get_product_record', { productId: F.productShared })
    expect(rows.map((a: any) => a.id)).toEqual([F.assetApi])
    expect(rows[0].coreFeatures).toMatchObject([{ title: 'Search', check: 'changed_since_check' }])
  })

  it('needs access to the product', async () => {
    expect(await run('get_product_record', { productId: F.productShared }, F.carol)).toEqual({ error: 'Product not found or not accessible' })
  })
})

describe('compact reads', () => {
  it('cuts an asset record down to its text and latest delivery', async () => {
    const [{ capabilityId }] = await accept([{ kind: 'add', workItemIds: [await item('first')], title: 'Exports', description: 'To CSV.' }])
    await accept([{ kind: 'improve', capabilityId, workItemIds: [await item('second')], summary: 'Adds Parquet' }])
    await item('bug', { type: 'bug', status: 'open', description: 'Long text' })
    const compact = await run('get_asset_record', { assetId: F.assetApi, fields: 'compact' })
    expect(compact.capabilities).toMatchObject([{ id: capabilityId, title: 'Exports', description: 'To CSV.', revision: expect.any(Number), deliveryCount: 2, lastDelivery: { summary: 'Adds Parquet', workItemId: 'second' } }])
    expect(compact.capabilities[0].deliveries).toBeUndefined()
    expect(compact.knownIssues).toEqual([{ id: 'bug', title: 'bug', type: 'bug', status: 'open', severity: 'medium' }])
    expect((await run('get_asset_record', { assetId: F.assetApi })).capabilities[0].deliveries).toHaveLength(2)

    await accept([{ kind: 'remove', capabilityId, summary: 'Gone', evidence: { commit: 'abc1234' } }])
    expect(await run('get_asset_record', { assetId: F.assetApi, fields: 'compact' })).toMatchObject({ capabilities: [], removed: [{ id: capabilityId, title: 'Exports' }] })
  })

  it('lists plans as an array in full, and in pages without descriptions when compact', async () => {
    const full = await run('list_code_plans', { productId: F.productShared })
    expect(Array.isArray(full)).toBe(true)
    expect(full[0]).toHaveProperty('description')
    const first = await run('list_code_plans', { productId: F.productShared, fields: 'compact', limit: 2 })
    expect(first).toMatchObject({ total: full.length, items: [{}, {}] })
    expect(first.items[0]).not.toHaveProperty('description')
    const rest = await run('list_code_plans', { productId: F.productShared, fields: 'compact', limit: 2, cursor: first.nextCursor })
    expect([...first.items, ...rest.items].map((p: any) => p.id)).toEqual(full.map((p: any) => p.id))
  })

  it('filters plans that look finished, and work items by asset', async () => {
    const { tasks } = await run('get_code_plan', { id: F.planActive })
    expect(await run('list_code_plans', { stale: true })).toEqual([])
    for (const t of tasks) await run('update_task_status', { id: t.id, status: 'done' })
    expect(await run('list_code_plans', { stale: true })).toMatchObject([{ id: F.planActive, stale: 'all_tasks_done' }])
    expect((await run('list_code_plans', { stale: false })).map((p: any) => p.id)).not.toContain(F.planActive)

    await item('on-api'); await item('on-db', { assetId: F.assetDb })
    expect((await run('list_work_items', { assetId: F.assetDb })).items.map((i: any) => i.id)).toEqual(['on-db'])
  })
})

describe('people', () => {
  it('says who the key belongs to and what it may do', async () => {
    const me = { id: F.bob, email: 'bob@test.local', name: 'Bob' }
    for (const [scopes, scope] of [[['read'], 'read'], [['read', 'review'], 'review'], [['read', 'author'], 'author'], [['read', 'write'], 'write']] as const) {
      expect(await run('whoami', {}, F.bob, [...scopes])).toEqual({ ...me, scope })
    }
    await expect(run('whoami', {}, 'deleted-user')).rejects.toThrow('Unauthorized')
  })

  it('lists who can be assigned, and accepts every address it lists', async () => {
    const { assignable } = await run('list_product_people', { productId: F.productShared })
    expect(assignable.map((p: any) => p.email).sort()).toEqual(['alice@test.local', 'bob@test.local'])
    for (const { email } of assignable) expect(await run('create_work_item', { productId: F.productShared, title: `For ${email}`, type: 'bug', ownerEmail: email })).toHaveProperty('id')
    await expect(run('list_product_people', { productId: F.productShared }, F.carol)).rejects.toThrow()
  })

  it('finds a member whose address was stored with capitals', async () => {
    await d.update(users).set({ email: 'Bob.Stone@Test.local' }).where(eq(users.id, F.bob))
    for (const email of ['bob.stone@test.local', 'Bob.Stone@Test.local', ' BOB.STONE@TEST.LOCAL ']) {
      expect(await run('create_work_item', { productId: F.productShared, title: email, type: 'bug', ownerEmail: email })).toMatchObject({ ownerId: F.bob })
    }
  })

  it('picks the member when an outsider has the same address in other letters', async () => {
    await d.insert(users).values({ id: 'outsider', email: 'BOB@test.local', name: 'Other Bob', role: 'viewer', featureFlags: {} })
    expect(await run('create_work_item', { productId: F.productShared, title: 'x', type: 'bug', ownerEmail: 'BOB@test.local' })).toMatchObject({ ownerId: F.bob })
    await d.delete(users).where(eq(users.id, 'outsider'))
  })

  it('refuses someone who shares no joined workspace, and says where to look', async () => {
    const assign = () => run('create_work_item', { productId: F.productShared, title: 'x', type: 'bug', ownerEmail: 'carol@test.local' })
    await expect(assign()).rejects.toThrow(/No workspace member.*list_product_people.*whoami/)
    // An invitation that hasn't been accepted doesn't count.
    await d.insert(organizationMembers).values({ id: 'invited', organizationId: F.org, userId: F.carol, role: 'viewer', joinedAt: null })
    await expect(assign()).rejects.toThrow('No workspace member')
  })

  it('creates no asset when an owner address is unknown', async () => {
    const create = (ownerEmails: string[]) => run('create_asset', { productId: F.productShared, name: 'Queue', type: 'service', ownerEmails })
    await expect(create(['bob@test.local', 'nobody@test.local'])).rejects.toThrow('nobody@test.local')
    expect(await d.select().from(assets).where(eq(assets.name, 'Queue'))).toEqual([])
    const made = await create(['bob@test.local'])
    expect((await run('get_asset', { id: made.id })).owners).toMatchObject([{ id: F.bob }])
  })
})

describe('cancel_plan', () => {
  it('keeps the plan, lists what is still open, and can be undone', async () => {
    await item('open-item', { status: 'in_progress' }); await item('done-item')
    for (const workItemId of ['open-item', 'done-item']) await run('link_work_item_to_plan', { workItemId, codePlanId: F.planActive })
    await run('link_work_item_to_plan', { workItemId: 'open-item', codePlanId: F.planDraft })
    const cancelled = await run('cancel_plan', { id: F.planActive })
    expect(cancelled).toMatchObject({ id: F.planActive, status: 'cancelled', openLinkedWorkItems: [{ id: 'open-item', status: 'in_progress', otherPlans: [{ id: F.planDraft }] }] })
    expect(cancelled.openLinkedWorkItems).toHaveLength(1)
    const plan = await run('get_code_plan', { id: F.planActive })
    expect(plan.status).toBe('cancelled')
    expect(plan.tasks.length).toBeGreaterThan(0)
    expect(await run('cancel_plan', { id: F.planActive })).toMatchObject({ status: 'cancelled' })
    expect(await run('activate_plan', { id: F.planActive, allowUnplannedWorkItems: true })).toMatchObject({ status: 'active' })
  })

  it('refuses a delivered plan, and callers who may not write', async () => {
    expect(await run('cancel_plan', { id: F.planCompleted })).toMatchObject({ error: expect.stringContaining('completed') })
    const release = await run('create_release', { productId: F.productShared, name: 'v1' })
    await run('attach_plan_to_release', { codePlanId: F.planActive, releaseId: release.id })
    await run('ship_release', { id: release.id })
    expect(await run('cancel_plan', { id: F.planActive })).toMatchObject({ error: expect.stringContaining('shipped release') })
    await expect(run('cancel_plan', { id: F.planDraft }, F.alice, ['read'])).rejects.toThrow('read-only')
    await expect(run('cancel_plan', { id: F.planDraft }, F.carol)).rejects.toThrow('accessible')
    expect((await run('get_code_plan', { id: F.planDraft })).status).toBe('draft')
  })
})

describe('remove_release_asset', () => {
  it('takes an asset off a planned release, but not a shipped one', async () => {
    const release = await run('create_release', { productId: F.productShared, name: 'v1' })
    const target = { releaseId: release.id, assetId: F.assetApi }
    await run('set_release_asset', { ...target, version: '1.0.0' })
    await expect(run('remove_release_asset', target, F.carol)).rejects.toThrow('accessible')
    expect(await run('remove_release_asset', target)).toMatchObject({ removed: true })
    expect((await run('get_release', { id: release.id })).assets).toEqual([])
    expect(await run('remove_release_asset', target)).toMatchObject({ error: expect.stringContaining('not on this release') })
    await run('set_release_asset', { ...target, version: '1.0.1' })
    await run('ship_release', { id: release.id })
    expect(await run('remove_release_asset', target)).toMatchObject({ error: expect.stringContaining('read-only') })
    expect((await run('get_release', { id: release.id })).assets).toHaveLength(1)
  })
})
