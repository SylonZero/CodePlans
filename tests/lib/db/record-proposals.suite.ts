// Proposed changes to an asset's record. Shared by the SQLite run
// (record-proposals.test.ts) and the Postgres run (record-proposals.pg.test.ts);
// each test seeds its own workspace.
import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from '@/lib/db/index'
import {
  assetCapabilities, assetCapabilityDeliveries, assets, codePlans, organizationMembers, organizations, products, recordProposals, syncLog, users, workItems,
} from '@/lib/db/schema'
import { graduateWorkItem, linkWorkItemToPlan, setAssetOwners, updateCapability, updateWorkItemStatus, createRelease, attachPlanToRelease } from '@/lib/db/mutations'
import { getAssetHistory, getAssetRecord } from '@/lib/db/queries'
import { decideRecordProposals, getRecordCapture, listRecordProposals, proposeRecordChanges, recordDecidedChanges, unrecordedWorkItems } from '@/lib/db/record-proposals'
import { completePlan, getCloseOutRecordForPlan, getCloseOutRecordForRelease, shipRelease } from '@/lib/db/close-out'
import { getEvidenceGaps } from '@/lib/db/evidence-gaps'
import { getMyWork } from '@/lib/db/my-work'
import { createSpec, linkSpec } from '@/lib/db/specs'
import type { RecordChange } from '@/lib/record-changes'

async function seed() {
  const userId = randomUUID(), orgId = randomUUID(), productId = randomUUID(), assetId = randomUUID(), otherAssetId = randomUUID()
  const tag = userId.slice(0, 8)
  await db.insert(users).values({ id: userId, email: `${tag}@test.local`, name: 'Alice', role: 'owner', featureFlags: {} })
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${tag}`, ownerId: userId, productLimit: 5 })
  await db.update(users).set({ organizationId: orgId }).where(eq(users.id, userId))
  await db.insert(organizationMembers).values({ organizationId: orgId, userId, role: 'owner', joinedAt: new Date() })
  await db.insert(products).values({ id: productId, name: 'Product', slug: `product-${tag}`, description: '', tags: [], organizationId: orgId, creatorId: userId })
  await db.insert(assets).values([{ id: assetId, productId, name: 'API', type: 'service' }, { id: otherAssetId, productId, name: 'Web', type: 'app' }])
  const person = { id: userId, kind: 'user' as const }
  const agent = { id: userId, kind: 'agent' as const }
  const plan = async (title: string, status: 'active' | 'completed' = 'active') => {
    const id = randomUUID()
    await db.insert(codePlans).values({ id, title, description: '', productId, type: 'feature', status, tags: [], creatorId: userId })
    return id
  }
  const item = async (title: string, opts: { plan?: string; on?: string | null; status?: string; type?: string } = {}) => {
    const id = randomUUID()
    await db.insert(workItems).values({
      id, title, productId, assetId: opts.on === undefined ? assetId : opts.on, type: (opts.type ?? 'feature') as 'feature',
      status: (opts.status ?? 'resolved') as 'resolved', severity: 'medium', tags: [],
    })
    if (opts.plan) await linkWorkItemToPlan(id, opts.plan, person)
    return id
  }
  const capability = async (title: string) => {
    const result = await graduateWorkItem(await item(title), undefined, person)
    if ('error' in result) throw new Error(result.error)
    return result.capability
  }
  const propose = async (change: RecordChange) => (await proposeRecordChanges({ assetId }, [change], agent))[0]
  const record = async (change: RecordChange) => (await recordDecidedChanges({ assetId }, [change], person))[0]
  const accept = async (proposalId: string, more: object = {}) => (await decideRecordProposals([{ proposalId, decision: 'accept', ...more }], person))[0]
  const reject = async (proposalId: string, reason?: string) => (await decideRecordProposals([{ proposalId, decision: 'reject', reason }], person))[0]
  const read = async (id = assetId) => (await getAssetRecord(id, userId))!
  const stored = async (id: string) => (await db.query.recordProposals.findFirst({ where: eq(recordProposals.id, id) }))!
  return { userId, productId, assetId, otherAssetId, person, agent, plan, item, capability, propose, record, accept, reject, read, stored }
}

export function recordProposalsSuite(label: string) {
  describe(`record proposals (${label})`, () => {
    it('leaves the record alone until a person accepts', async () => {
      const s = await seed()
      const cap = await s.capability('Bulk export')
      const item = await s.item('Parquet output')
      const filed = await s.propose({ kind: 'improve', workItemIds: [item], capabilityId: cap.id, summary: 'Adds Parquet', evidence: { files: ['src/export.ts'], commit: 'abc' } })

      expect(filed).toMatchObject({ outcome: 'filed', title: 'Bulk export' })
      let record = await s.read()
      expect(record.pendingProposalCount).toBe(1)
      expect(record.candidates).toEqual([])
      expect(record.capabilities[0].deliveries).toHaveLength(1)

      expect(await s.accept(filed.proposalId!)).toMatchObject({ outcome: 'accepted', capabilityId: cap.id })
      record = await s.read()
      expect(record.pendingProposalCount).toBe(0)
      expect(record.capabilities).toHaveLength(1)
      expect(record.capabilities[0].deliveries).toMatchObject([{ kind: 'introduced' }, { kind: 'improved', summary: 'Adds Parquet', workItemId: item }])
      expect(record.capabilities[0].revision).toBe(1)
      const [listed] = await listRecordProposals([s.assetId], 'accepted')
      expect(listed).toMatchObject({ subject: 'Bulk export', proposedByKind: 'agent', decidedBy: 'Alice', decidedByKind: 'user', evidence: { commit: 'abc' } })
    })

    it('adds one capability for several items, with a delivery each', async () => {
      const s = await seed()
      const [a, b] = [await s.item('Import CSV'), await s.item('Import XLSX')]
      const filed = await s.propose({ kind: 'add', workItemIds: [a, b], title: 'Spreadsheet import', description: 'Reads both.', area: 'Import' })
      await s.accept(filed.proposalId!)
      const { capabilities, candidates } = await s.read()
      expect(candidates).toEqual([])
      expect(capabilities).toMatchObject([{ title: 'Spreadsheet import', description: 'Reads both.', area: 'Import',
        deliveries: [{ kind: 'introduced', workItemId: a }, { kind: 'improved', workItemId: b }] }])
    })

    it('files a repeat once, and refiles a rejected change only for a newer commit', async () => {
      const s = await seed()
      const change: RecordChange = { kind: 'add', workItemIds: [await s.item('Audit log')], evidence: { commit: 'c1' } }
      const first = await s.propose(change)
      expect(await s.propose(change)).toMatchObject({ outcome: 'already_pending', proposalId: first.proposalId })
      await s.reject(first.proposalId!, 'Internal only')
      expect(await s.propose(change)).toMatchObject({ outcome: 'already_rejected', proposalId: first.proposalId, reason: 'Internal only' })
      expect(await s.propose({ ...change, evidence: undefined })).toMatchObject({ outcome: 'already_rejected' })
      expect(await s.propose({ ...change, evidence: { commit: 'c2' } })).toMatchObject({ outcome: 'filed' })
      expect(await s.accept(first.proposalId!)).toMatchObject({ outcome: 'already_decided', status: 'rejected' })
    })

    it('asks again when the core feature changed after filing', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const filed = await s.propose({ kind: 'update', capabilityId: cap.id, description: 'Proposed text', evidence: { note: 'It ranks by date' } })
      await updateCapability(cap.id, { description: 'Edited by hand' }, s.person)
      expect((await listRecordProposals([s.assetId], 'pending'))[0].capabilityChanged).toBe(true)

      const changed = await s.accept(filed.proposalId!)
      expect(changed).toMatchObject({ outcome: 'changed', current: { description: 'Edited by hand', revision: 2 } })
      expect((await s.stored(filed.proposalId!)).status).toBe('pending')
      expect(await s.accept(filed.proposalId!, { capabilityRevision: 2, edits: { description: 'Agreed text' } })).toMatchObject({ outcome: 'accepted' })
      expect((await s.read()).capabilities[0]).toMatchObject({ description: 'Agreed text', revision: 3 })
    })

    it('only records delivered features and enhancements on the right asset', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const open = await s.item('Not done', { status: 'in_progress' })
      const filed = await s.propose({ kind: 'add', workItemIds: [open] })
      expect(await s.accept(filed.proposalId!)).toMatchObject({ outcome: 'error', error: expect.stringContaining('Resolve "Not done" first') })
      expect((await s.stored(filed.proposalId!)).status).toBe('pending')
      await updateWorkItemStatus(open, 'resolved', s.person)
      expect(await s.accept(filed.proposalId!)).toMatchObject({ outcome: 'accepted' })

      const errors = [
        await s.propose({ kind: 'add', workItemIds: [await s.item('A bug', { type: 'bug' })] }),
        await s.propose({ kind: 'add', workItemIds: [await s.item('Homeless', { on: null })] }),
        await s.propose({ kind: 'improve', workItemIds: [await s.item('Elsewhere', { on: s.otherAssetId })], capabilityId: cap.id }),
        await s.propose({ kind: 'improve', capabilityId: cap.id }),
        await s.propose({ kind: 'add', title: 'From thin air' }),
        await s.propose({ kind: 'verify', capabilityId: cap.id }),
        await s.propose({ kind: 'update', capabilityId: cap.id, evidence: { note: 'x' } }),
        await s.propose({ kind: 'remove', capabilityId: cap.id }),
        await s.propose({ kind: 'add', workItemIds: [await s.item('Spec')], specId: randomUUID() }),
        await s.propose({ kind: 'add', workItemIds: [randomUUID()] }),
      ]
      expect(errors.map((e) => e.outcome)).toEqual(errors.map(() => 'error'))
    })

    it('takes nothing from another product', async () => {
      const [s, other] = [await seed(), await seed()]
      const theirs = await other.capability('Private')
      const item = await other.item('Private item')
      for (const change of [
        { kind: 'verify', capabilityId: theirs.id, evidence: { commit: 'c' } }, { kind: 'add', workItemIds: [item] },
      ] as RecordChange[]) {
        const [result] = await recordDecidedChanges({ productId: s.productId }, [change], s.person)
        expect(result.outcome).toBe('error')
        expect(result.error).not.toContain('Private')
      }
    })

    it('records a check against the code, and a capability found in it', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const verify = await s.propose({ kind: 'verify', capabilityId: cap.id, evidence: { commit: 'c9' } })
      const add = await s.propose({ kind: 'add', title: 'Rate limits', description: 'Per key.', evidence: { files: ['src/limit.ts'], commit: 'c9' } })
      await decideRecordProposals([verify, add].map((p) => ({ proposalId: p.proposalId!, decision: 'accept' as const })), s.person)
      const byTitle = new Map((await s.read()).capabilities.map((c) => [c.title, c]))
      expect(byTitle.get('Search')).toMatchObject({ verifiedCommit: 'c9', revision: 1 })
      expect(byTitle.get('Rate limits')).toMatchObject({ source: 'reconciled', verifiedCommit: 'c9', deliveries: [] })
      expect(await s.propose({ kind: 'verify', capabilityId: cap.id, evidence: { commit: 'c9' } })).toMatchObject({ outcome: 'already_recorded' })
      expect(await s.propose({ kind: 'add', title: ' rate  limits', evidence: { commit: 'c10' } })).toMatchObject({ outcome: 'already_recorded' })
    })

    it('files nothing new when the same code is checked again', async () => {
      const s = await seed()
      const commit = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b'
      const cap = await s.capability('Search')
      const update: RecordChange = { kind: 'update', capabilityId: cap.id, description: 'Ranks by relevance.', evidence: { commit } }
      await s.accept((await s.propose(update)).proposalId!)
      expect((await s.read()).capabilities[0]).toMatchObject({ verifiedCommit: commit, changedSinceCheck: undefined })
      // The same check again, worded differently and with a short hash.
      for (const again of [
        { ...update, description: 'Results are ranked by relevance.', evidence: { commit: commit.slice(0, 7) } },
        { kind: 'verify', capabilityId: cap.id, evidence: { commit: commit.slice(0, 12).toUpperCase() } },
        { kind: 'remove', capabilityId: cap.id, summary: 'Gone', evidence: { commit } },
      ] as RecordChange[]) expect(await s.propose(again)).toMatchObject({ outcome: 'already_recorded', capabilityId: cap.id })
      expect((await s.read()).pendingProposalCount).toBe(0)
      // A person's own request needs no commit, and newer code reopens the question.
      const asked = await s.propose({ kind: 'update', capabilityId: cap.id, description: 'Shorter.', summary: 'Asked to shorten it' })
      expect(asked).toMatchObject({ outcome: 'filed' })
      await s.reject(asked.proposalId!, 'Fine as it is')
      expect(await s.propose({ ...update, evidence: { commit: 'ffffffff' } })).toMatchObject({ outcome: 'filed' })
    })

    it('files a correction of a check at the same commit, once, with evidence', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const evidence = { commit: 'c1c1c1c', files: ['src/search.ts'], note: 'The limit is 50, not 100.' }
      await s.accept((await s.propose({ kind: 'verify', capabilityId: cap.id, evidence: { commit: evidence.commit } })).proposalId!)
      const fix: RecordChange = { kind: 'update', capabilityId: cap.id, description: 'Returns up to 50.', summary: 'Wrong limit', evidence }
      expect(await s.propose(fix)).toMatchObject({ outcome: 'already_recorded' })

      // It has to say what the check missed, and only corrects text.
      for (const partial of [{ commit: evidence.commit }, { ...evidence, note: undefined }, { ...evidence, files: [] }, { ...evidence, commit: undefined }]) {
        expect(await s.propose({ ...fix, correctsCheck: true, evidence: partial })).toMatchObject({ outcome: 'error', error: expect.stringContaining('what the last check missed') })
      }
      expect(await s.propose({ kind: 'verify', capabilityId: cap.id, evidence, correctsCheck: true })).toMatchObject({ outcome: 'error', error: expect.stringContaining('update or remove') })

      const filed = await s.propose({ ...fix, correctsCheck: true })
      expect(filed).toMatchObject({ outcome: 'filed' })
      expect(await s.propose({ ...fix, correctsCheck: true })).toMatchObject({ outcome: 'already_pending', proposalId: filed.proposalId })
      await s.reject(filed.proposalId!, 'It is 100 for admins')
      expect(await s.propose({ ...fix, correctsCheck: true })).toMatchObject({ outcome: 'already_rejected', reason: 'It is 100 for admins' })

      const removal = await s.propose({ kind: 'remove', capabilityId: cap.id, summary: 'Never existed', evidence, correctsCheck: true })
      expect(await s.accept(removal.proposalId!)).toMatchObject({ outcome: 'accepted' })
      expect((await s.read()).capabilities[0].status).toBe('removed')
    })

    it('counts an improvement as a check only when its text was written from the code', async () => {
      const s = await seed()
      const cap = await s.capability('Export')
      const first = await s.propose({ kind: 'improve', workItemIds: [await s.item('Parquet')], capabilityId: cap.id, evidence: { commit: 'aaaaaaa1' } })
      await s.accept(first.proposalId!)
      expect((await s.read()).capabilities[0].verifiedCommit ?? null).toBeNull()

      const second = await s.propose({
        kind: 'improve', workItemIds: [await s.item('Filters')], capabilityId: cap.id,
        description: 'Exports to CSV and Parquet, filtered by date.', evidence: { commit: 'bbbbbbb2' },
      })
      await s.accept(second.proposalId!)
      expect((await s.read()).capabilities[0]).toMatchObject({ verifiedCommit: 'bbbbbbb2', changedSinceCheck: undefined, description: 'Exports to CSV and Parquet, filtered by date.' })
    })

    it('can check the same code again once the text or the work behind it changed', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const verify: RecordChange = { kind: 'verify', capabilityId: cap.id, evidence: { commit: 'c9' } }
      await s.accept((await s.propose(verify)).proposalId!)
      await db.update(assetCapabilities).set({ verifiedAt: new Date(Date.now() - 60_000) }).where(eq(assetCapabilities.id, cap.id))
      await updateCapability(cap.id, { description: 'Edited by hand' }, s.person)
      expect((await s.read()).capabilities[0].changedSinceCheck).toBe(true)
      expect(await s.propose(verify)).toMatchObject({ outcome: 'filed' })
    })

    it("treats a short hash as the commit it was rejected at", async () => {
      const s = await seed()
      const add = (commit: string): RecordChange => ({ kind: 'add', title: 'Debug page', evidence: { commit } })
      await s.reject((await s.propose(add('abcdef1234567890'))).proposalId!, 'Not a feature')
      expect(await s.propose(add('abcdef1'))).toMatchObject({ outcome: 'already_rejected', reason: 'Not a feature' })
      expect(await s.propose(add('abcdef2'))).toMatchObject({ outcome: 'filed' })
    })

    it('names a core feature that has no recorded creator', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      await db.update(assetCapabilities).set({ createdById: null, createdByKind: null }).where(eq(assetCapabilities.id, cap.id))
      await s.propose({ kind: 'verify', capabilityId: cap.id, evidence: { commit: 'c1' } })
      expect(await listRecordProposals([s.assetId], 'pending')).toMatchObject([{ subject: 'Search', capability: { id: cap.id, revision: 1 } }])
    })

    it('keeps a tombstone for a removed capability', async () => {
      const s = await seed()
      const cap = await s.capability('Fax')
      const gone = await s.propose({ kind: 'remove', capabilityId: cap.id, summary: 'Deleted in v2' })
      const late = await s.propose({ kind: 'update', capabilityId: cap.id, title: 'Fax v2', summary: 'Rename' })
      await s.accept(gone.proposalId!)
      const [row] = await db.select().from(assetCapabilities).where(eq(assetCapabilities.id, cap.id))
      expect(row).toMatchObject({ status: 'removed', revision: 2 })
      expect(row.description).toContain('**Removed:** Deleted in v2')
      expect(await s.accept(late.proposalId!)).toMatchObject({ outcome: 'error', error: expect.stringContaining('no longer in the record') })
    })

    it('counts "no change" as decided, and lets a person change their mind', async () => {
      const s = await seed()
      const plan = await s.plan('Tidy', 'completed')
      const item = await s.item('Internal rename', { plan })
      expect((await unrecordedWorkItems([plan])).map((i) => i.id)).toEqual([item])
      expect(await s.record({ kind: 'no_change', workItemIds: [item] })).toMatchObject({ outcome: 'accepted' })
      expect(await unrecordedWorkItems([plan])).toEqual([])
      const record = await s.read()
      expect(record.candidates).toEqual([])
      expect(record.capabilities).toEqual([])
      expect(await s.propose({ kind: 'add', workItemIds: [item] })).toMatchObject({ outcome: 'already_recorded' })
      expect(await s.record({ kind: 'add', workItemIds: [item] })).toMatchObject({ outcome: 'accepted' })
      expect((await s.read()).capabilities).toHaveLength(1)
    })

    it('keeps the delivery when the item is reopened', async () => {
      const s = await seed()
      const item = await s.item('Webhooks')
      await s.record({ kind: 'add', workItemIds: [item] })
      await updateWorkItemStatus(item, 'open', s.person)
      expect((await s.read()).capabilities[0].deliveries).toHaveLength(1)
    })

    it('settles other proposals about the same items when a person decides directly', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const item = await s.item('Fuzzy search')
      const asNew = await s.propose({ kind: 'add', workItemIds: [item], title: 'Fuzzy search' })
      expect(await s.record({ kind: 'improve', workItemIds: [item], capabilityId: cap.id })).toMatchObject({ outcome: 'accepted' })
      expect(await s.stored(asNew.proposalId!)).toMatchObject({ status: 'rejected', reason: expect.stringContaining('another way') })

      const next = await s.item('Search filters')
      const same = await s.propose({ kind: 'improve', workItemIds: [next], capabilityId: cap.id })
      const direct = await s.record({ kind: 'improve', workItemIds: [next], capabilityId: cap.id, summary: 'Filters by date' })
      expect(direct.proposalId).toBe(same.proposalId)
      expect((await s.read()).capabilities[0].deliveries.map((d) => d.summary)).toContain('Filters by date')
    })

    it('refuses two rewrites of one capability in a call, and keeps the first', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const results = await recordDecidedChanges({ assetId: s.assetId }, [
        { kind: 'improve', workItemIds: [await s.item('One')], capabilityId: cap.id, description: 'First' },
        { kind: 'improve', workItemIds: [await s.item('Two')], capabilityId: cap.id, description: 'Second' },
      ], s.person)
      expect(results.map((r) => r.outcome)).toEqual(['accepted', 'error'])
      expect((await s.read()).capabilities[0].description).toBe('First')
    })

    it('records an item once when two people accept at the same time', async () => {
      const s = await seed()
      const filed = await s.propose({ kind: 'add', workItemIds: [await s.item('Race')] })
      const results = await Promise.all([s.accept(filed.proposalId!), s.accept(filed.proposalId!)])
      expect(results.filter((r) => r.outcome === 'accepted')).toHaveLength(1)
      const caps = await db.select().from(assetCapabilities).where(and(eq(assetCapabilities.assetId, s.assetId), eq(assetCapabilities.title, 'Race')))
      expect(caps).toHaveLength(1)
      expect(await db.select().from(assetCapabilityDeliveries).where(eq(assetCapabilityDeliveries.capabilityId, caps[0].id))).toHaveLength(1)
    })

    it('asks for the spec when several are linked, and pins the chosen one', async () => {
      const s = await seed()
      const item = await s.item('Quotas')
      const [a, b] = [await createSpec({ productId: s.productId, title: 'A', body: 'a', specType: 'feature' }, s.userId), await createSpec({ productId: s.productId, title: 'B', body: 'b', specType: 'feature' }, s.userId)]
      for (const spec of [a, b]) await linkSpec(spec.id, 'work_item', item, undefined, s.userId)
      const filed = await s.propose({ kind: 'add', workItemIds: [item] })
      expect(await s.accept(filed.proposalId!)).toMatchObject({ outcome: 'error', error: expect.stringContaining('Several specs') })
      expect(await s.accept(filed.proposalId!, { edits: { specId: b.id } })).toMatchObject({ outcome: 'accepted' })
      expect((await s.read()).capabilities[0].deliveries[0]).toMatchObject({ specId: b.id, specVersion: 1 })
    })

    it('writes an audit event and a history entry for each decision', async () => {
      const s = await seed()
      const yes = await s.propose({ kind: 'add', workItemIds: [await s.item('Exports')] })
      const no = await s.propose({ kind: 'add', workItemIds: [await s.item('Refactor')] })
      await decideRecordProposals([{ proposalId: yes.proposalId!, decision: 'accept' }], s.agent, { channel: 'chat' })
      await s.reject(no.proposalId!, 'Nothing new')
      const events = (await db.select().from(syncLog).where(eq(syncLog.entityId, s.assetId))).map((e) => e.event)
      expect(events).toEqual(expect.arrayContaining(['record_change_proposed', 'capability_graduated', 'record_change_rejected']))
      const history = (await getAssetHistory(s.assetId, s.userId))!.filter((e) => e.kind === 'record_decision')
      expect(history).toHaveLength(2)
      expect(history).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: 'Exports', recordStatus: 'accepted', authorKind: 'agent' }),
        expect.objectContaining({ title: 'Refactor', recordStatus: 'rejected', body: 'Nothing new', authorKind: 'user' }),
      ]))
      expect((await s.stored(yes.proposalId!)).channel).toBe('chat')
    })

    it("puts pending proposals in the owner's work instead of the unrecorded gap", async () => {
      const s = await seed()
      await setAssetOwners(s.assetId, [s.userId], s.person)
      const item = await s.item('Alerts')
      const gaps = async () => (await getEvidenceGaps([s.productId])).filter((g) => g.key === `ungraduated_feature:${item}`)
      await db.update(workItems).set({ updatedAt: new Date(Date.now() - 60 * 86_400_000) }).where(eq(workItems.id, item))
      expect(await gaps()).toHaveLength(1)
      const filed = await s.propose({ kind: 'add', workItemIds: [item] })
      const mine = async () => (await getMyWork(s.userId)).needsYou.filter((i) => i.kind === 'record_proposals')
      expect(await mine()).toMatchObject([{ title: 'API', detail: '1 proposed change to its record', url: `/assets/${s.assetId}?tab=record` }])
      expect(await gaps()).toEqual([])
      await s.accept(filed.proposalId!)
      expect(await mine()).toEqual([])
    })
  })

  describe(`capturing the record at close-out (${label})`, () => {
    it('resolves, records and completes in one call once a person has agreed', async () => {
      const s = await seed()
      const cap = await s.capability('Bulk export')
      const plan = await s.plan('Parquet')
      const [improves, internal, later] = [
        await s.item('Parquet output', { plan, status: 'in_progress' }), await s.item('Rename module', { plan, status: 'in_progress' }), await s.item('Undecided', { plan, status: 'in_progress' }),
      ]
      const result = await completePlan(plan, {
        resolveLinkedWorkItems: [improves, internal, later], acceptRecordChanges: true, channel: 'chat',
        recordChanges: [
          { kind: 'improve', workItemIds: [improves], capabilityId: cap.id, summary: 'Adds Parquet' },
          { kind: 'no_change', workItemIds: [internal] },
        ],
      }, s.agent)
      expect(result!.plan.status).toBe('completed')
      expect(result!.recordChanges!.map((r) => r.outcome)).toEqual(['accepted', 'accepted'])
      expect(result!.unrecordedWorkItems).toEqual([{ id: later, title: 'Undecided', assetId: s.assetId }])
      const { capabilities } = await s.read()
      expect(capabilities).toHaveLength(1)
      expect(capabilities[0].deliveries[1]).toMatchObject({ summary: 'Adds Parquet', codePlanId: plan })
    })

    it('files the changes as proposals when nobody has agreed, and still completes', async () => {
      const s = await seed()
      const plan = await s.plan('Alerts')
      const item = await s.item('Alerts', { plan, status: 'in_progress' })
      const result = await completePlan(plan, { resolveLinkedWorkItems: [item], recordChanges: [{ kind: 'add', workItemIds: [item] }] }, s.agent)
      expect(result!.plan.status).toBe('completed')
      expect(result!.recordChanges![0].outcome).toBe('filed')
      expect(result!.unrecordedWorkItems).toEqual([{ id: item, title: 'Alerts', assetId: s.assetId, pendingProposalId: result!.recordChanges![0].proposalId }])
      const record = await s.read()
      expect(record.capabilities).toEqual([])
      expect(record.pendingProposalCount).toBe(1)
    })

    it('completes even when a record change is refused', async () => {
      const s = await seed()
      const plan = await s.plan('Half')
      const item = await s.item('Still open', { plan, status: 'in_progress' })
      const result = await completePlan(plan, { acceptRecordChanges: true, recordChanges: [{ kind: 'add', workItemIds: [item] }] }, s.person)
      expect(result!.plan.status).toBe('completed')
      expect(result!.recordChanges![0]).toMatchObject({ outcome: 'error' })
    })

    it('does the same when a release ships', async () => {
      const s = await seed()
      const plan = await s.plan('Alerts', 'completed')
      const item = await s.item('Alerts', { plan })
      const release = await createRelease({ productId: s.productId, name: 'v1' }, s.userId)
      await attachPlanToRelease(plan, release.id, s.person)
      expect((await getCloseOutRecordForRelease(release.id)).items.map((i) => i.id)).toEqual([item])
      const result = await shipRelease(release.id, { acceptRecordChanges: true, recordChanges: [{ kind: 'add', workItemIds: [item] }] }, s.person)
      expect(result!.unrecordedWorkItems).toEqual([])
      expect((await s.read()).capabilities[0].deliveries[0]).toMatchObject({ codePlanId: plan, releaseId: release.id })
    })

    it('gives the dialog what it asks about', async () => {
      const s = await seed()
      const cap = await s.capability('Search')
      const plan = await s.plan('Search work')
      const proposed = await s.item('Fuzzy', { plan })
      const homeless = await s.item('No asset', { plan, on: null, status: 'open' })
      await s.item('A bug', { plan, type: 'bug' })
      const done = await s.item('Already recorded', { plan })
      await s.record({ kind: 'no_change', workItemIds: [done] })
      const filed = await s.propose({ kind: 'improve', workItemIds: [proposed], capabilityId: cap.id, summary: 'Typos' })
      const spec = await createSpec({ productId: s.productId, title: 'Search spec', body: 'x', specType: 'feature' }, s.userId)
      await linkSpec(spec.id, 'code_plan', plan, 'creates', s.userId)

      const capture = await getCloseOutRecordForPlan(plan)
      expect(capture.items.map((i) => i.id).sort()).toEqual([proposed, homeless].sort())
      expect(capture.items.find((i) => i.id === proposed)!.proposal).toMatchObject({ id: filed.proposalId, kind: 'improve', capabilityId: cap.id, summary: 'Typos', proposedByKind: 'agent' })
      expect(capture.items.find((i) => i.id === homeless)).toMatchObject({ resolved: false })
      expect(capture.capabilities[s.assetId]).toMatchObject([{ id: cap.id, title: 'Search', revision: 1 }])
      expect(capture.unfinishedSpecs).toEqual([{ id: spec.id, title: 'Search spec', status: 'draft' }])
      expect(await getRecordCapture([])).toEqual({ items: [], capabilities: {} })
    })
  })
}
