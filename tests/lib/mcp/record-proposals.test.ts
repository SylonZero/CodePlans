import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { db } from '@/lib/db'
import { recordProposals, workItems } from '@/lib/db/schema.sqlite'
const { registered } = vi.hoisted(() => ({ registered: new Map<string, (...args: any[]) => Promise<any>>() }))
vi.mock('mcp-handler', () => ({
  createMcpHandler: (register: (server: any) => void) => {
    register({ tool: (name: string, _description: string, _schema: unknown, handler: (...args: any[]) => Promise<any>) => registered.set(name, handler) })
    return () => {}
  },
  withMcpAuth: (handler: unknown) => handler,
}))
beforeAll(async () => { await runMigrations(); await import('@/app/api/mcp/[transport]/route') })
beforeEach(async () => {
  await seedFixtures()
  await (db as any).insert(workItems).values({ id: ITEM, productId: F.productShared, assetId: F.assetApi, title: 'Bulk export', type: 'feature', status: 'resolved' })
})
afterEach(clearTables)
const ITEM = 'record-item'
const run = async (tool: string, data: unknown, user = F.alice as string, scopes = ['read', 'write']) =>
  JSON.parse((await registered.get(tool)!({ status: 'pending', ...(data as object) }, { authInfo: { scopes, extra: { userId: user } } })).content[0].text)
const propose = async (over: object = {}) =>
  (await run('propose_record_changes', { assetId: F.assetApi, changes: [{ kind: 'add', workItemIds: [ITEM], ...over }] })).results[0]

describe('record proposal tools', () => {
  it('files, lists and accepts a change, and says an agent recorded the decision', async () => {
    const { results, proposalsHint } = await run('propose_record_changes', { assetId: F.assetApi, changes: [{ kind: 'add', workItemIds: [ITEM], title: 'Exports in bulk' }] })
    expect(results[0]).toMatchObject({ outcome: 'filed', title: 'Exports in bulk' })
    expect(proposalsHint).toContain('decide_record_proposals')
    expect(await run('get_asset_record', { assetId: F.assetApi })).toMatchObject({ capabilities: [], candidates: [], pendingProposalCount: 1 })
    for (const by of [{ assetId: F.assetApi }, { productId: F.productShared }]) {
      expect((await run('list_record_proposals', by)).proposals).toMatchObject([{ id: results[0].proposalId, subject: 'Exports in bulk', proposedByKind: 'agent' }])
    }
    const decided = await run('decide_record_proposals', { decisions: [{ proposalId: results[0].proposalId, decision: 'accept', edits: { title: 'Exports everything' } }], channel: 'chat' })
    expect(decided.results).toMatchObject([{ outcome: 'accepted' }])
    expect((await run('get_asset_record', { assetId: F.assetApi })).capabilities).toMatchObject([{ title: 'Exports everything', revision: 1 }])
    expect((await run('list_record_proposals', { assetId: F.assetApi, status: 'accepted' })).proposals)
      .toMatchObject([{ decidedBy: 'Alice', decidedByKind: 'agent', channel: 'chat' }])
  })

  it('keeps the reason for a rejection and returns it on a repeat', async () => {
    const filed = await propose()
    await run('decide_record_proposals', { decisions: [{ proposalId: filed.proposalId, decision: 'reject', reason: 'Internal' }] })
    expect(await propose()).toMatchObject({ outcome: 'already_rejected', reason: 'Internal' })
  })

  it('needs write access to propose or decide, and read access to list', async () => {
    const filed = await propose()
    const decisions = [{ proposalId: filed.proposalId, decision: 'accept' }]
    const change = { assetId: F.assetApi, changes: [{ kind: 'add', workItemIds: [ITEM] }] }
    await expect(run('decide_record_proposals', { decisions }, F.alice, ['read'])).rejects.toThrow('read-only')
    await expect(run('propose_record_changes', change, F.alice, ['read'])).rejects.toThrow('read-only')
    await expect(run('decide_record_proposals', { decisions }, F.carol)).rejects.toThrow('accessible')
    await expect(run('propose_record_changes', change, F.carol)).rejects.toThrow('accessible')
    expect(await run('list_record_proposals', { assetId: F.assetApi }, F.carol)).toMatchObject({ error: expect.stringContaining('not accessible') })
    await expect(run('list_record_proposals', { productId: F.productShared }, F.carol)).rejects.toThrow('not accessible')
    expect((await (db as any).select().from(recordProposals)).map((p: { status: string }) => p.status)).toEqual(['pending'])
    expect((await run('decide_record_proposals', { decisions: [{ proposalId: 'nope', decision: 'accept' }] })).results).toMatchObject([{ outcome: 'error' }])
  })

  it('completes a plan with its record changes: filed without a yes, accepted with one', async () => {
    const plan = async (id: string) => {
      const created = await run('create_code_plan', { productId: F.productShared, title: id, type: 'feature', workItemIds: [id], targetAssetIds: [], description: '', tags: [] })
      return created.id as string
    }
    const recordChanges = [{ kind: 'add', workItemIds: [ITEM] }]
    const filed = await run('complete_plan', { id: await plan(ITEM), recordChanges })
    expect(filed).toMatchObject({ status: 'completed', recordChanges: [{ outcome: 'filed' }], unrecordedWorkItems: [{ id: ITEM, pendingProposalId: expect.any(String) }] })
    expect(filed.unrecordedHint).toBeUndefined()

    const accepted = await run('complete_plan', { id: await plan(ITEM), recordChanges, acceptRecordChanges: true, channel: 'chat' })
    expect(accepted).toMatchObject({ recordChanges: [{ outcome: 'accepted', proposalId: filed.recordChanges[0].proposalId }], unrecordedWorkItems: [] })
  })

  it('points out delivered items nobody has recorded', async () => {
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Plan', type: 'feature', workItemIds: [ITEM], targetAssetIds: [], description: '', tags: [] })
    expect(await run('complete_plan', { id: plan.id })).toMatchObject({ unrecordedWorkItems: [{ id: ITEM, title: 'Bulk export' }], unrecordedHint: expect.stringContaining('propose_record_changes') })
  })
})
