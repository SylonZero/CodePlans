// What people learn about a product they can't open: who can be mentioned or
// assigned, who is notified, and what the lists show. Shared by the SQLite run
// (restricted-product.test.ts) and the Postgres run
// (restricted-product.pg.test.ts); each test seeds its own workspace.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from '@/lib/db/index'
import {
  users, organizations, organizationMembers, products, assets, codePlans, integrations, notificationDeliveries, notifications, productAccessGrants,
} from '@/lib/db/schema'
import { archiveProduct, createTask, createWorkItem, deleteProduct, setAssetOwners, updateTask, updateWorkItem } from '@/lib/db/mutations'
import { addComment, getProductAudience, getProductAudiences } from '@/lib/db/comments'
import { addProductMember } from '@/lib/db/responsibilities'
import { getReviewerPool, requestReview } from '@/lib/db/reviews'
import { countUnread, listNotifications } from '@/lib/db/notifications'
import { listMutes, saveEmailChannel, setMuted } from '@/lib/db/notification-settings'
import { notifyPrMerged, notifySyncImports } from '@/lib/db/notification-rules'
import { getActivityFeed, getProductOptions } from '@/lib/db/queries'
import {
  canSeeProduct, grantProductAccess, productViewerIds, revokeProductAccess, setProductAccessRestricted,
} from '@/lib/db/product-access'

/**
 * A workspace with one product. Cleo created it; Ada is an org admin; Meg and
 * Nia are editors. Pat was invited but hasn't joined; Olga is in no workspace.
 */
async function seed() {
  const ids = { ada: randomUUID(), cleo: randomUUID(), meg: randomUUID(), nia: randomUUID(), pat: randomUUID(), olga: randomUUID() }
  const orgId = randomUUID()
  const productId = randomUUID()
  const openId = randomUUID()
  const assetId = randomUUID()
  const planId = randomUUID()
  const tag = orgId.slice(0, 8)
  await db.insert(users).values(Object.entries(ids).map(([name, id]) => (
    { id, email: `${name}-${tag}@test.local`, name: name[0].toUpperCase() + name.slice(1), role: 'editor' as const, featureFlags: {} })))
  await db.insert(organizations).values({ id: orgId, name: 'Acme', slug: `acme-${tag}`, ownerId: ids.ada, productLimit: 5 })
  await db.insert(organizationMembers).values([
    { organizationId: orgId, userId: ids.ada, role: 'admin' as const, joinedAt: new Date() },
    ...[ids.cleo, ids.meg, ids.nia].map((userId) => ({ organizationId: orgId, userId, role: 'editor' as const, joinedAt: new Date() })),
    { organizationId: orgId, userId: ids.pat, role: 'editor' as const, joinedAt: null },
  ])
  const product = { description: '', tags: [], organizationId: orgId, creatorId: ids.cleo }
  await db.insert(products).values([
    { ...product, id: productId, name: 'Secret', slug: `secret-${tag}` },
    { ...product, id: openId, name: 'Open', slug: `open-${tag}` },
  ])
  await db.insert(assets).values({ id: assetId, productId, name: 'API', type: 'service', description: '', tags: [] })
  await db.insert(codePlans).values({ id: planId, title: 'Plan', description: '', productId, type: 'feature', status: 'active', tags: [], creatorId: ids.cleo })

  const cleo = { id: ids.cleo, kind: 'user' as const }
  /** Limit the product to a list with only Meg on it: Ada and Cleo get in without a grant, Nia doesn't. */
  const restrict = async () => {
    await setProductAccessRestricted(productId, true, cleo)
    for (const userId of [ids.ada, ids.cleo, ids.nia]) {
      const grant = await db.query.productAccessGrants.findFirst({ where: and(eq(productAccessGrants.productId, productId), eq(productAccessGrants.userId, userId)) })
      expect(await revokeProductAccess(grant!.id, cleo)).toBe(true)
    }
  }
  /** Everything stored for a person, whether or not their lists would show it. */
  const stored = async (userId: string) =>
    (await db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => n.eventType).sort()
  const comment = (mentions: string[] = [], parentId?: string) =>
    addComment({ subjectType: 'code_plan', subjectId: planId, body: 'The secret text', mentions, parentId }, cleo)
  return { ...ids, orgId, productId, openId, assetId, planId, actor: cleo, restrict, stored, comment }
}

const names = (people: { name: string }[]) => people.map((p) => p.name)

export function restrictedProductSuite(label: string) {
  describe(`who can see a product (${label})`, () => {
    it('answers the same as canSeeProduct for every person', async () => {
      const s = await seed()
      const everyone = [s.ada, s.cleo, s.meg, s.nia, s.pat, s.olga]
      const check = async (opts: { includeArchived?: boolean } = {}) => {
        const product = (await db.query.products.findFirst({ where: eq(products.id, s.productId) }))!
        const viewers = (await productViewerIds([s.productId], opts)).get(s.productId)!
        for (const id of everyone) expect(viewers.has(id)).toBe(await canSeeProduct(id, product, opts))
        return viewers.size
      }
      expect(await check()).toBe(4) // open: every joined member
      await s.restrict()
      expect(await check()).toBe(3) // restricted: admin, creator, Meg
      await archiveProduct(s.productId, s.actor)
      expect(await check()).toBe(0)
      expect(await check({ includeArchived: true })).toBe(3)
    })

    it('has no viewers for a product that does not exist', async () => {
      const id = randomUUID()
      expect((await productViewerIds([id])).get(id)!.size).toBe(0)
      expect((await productViewerIds([])).size).toBe(0)
    })

    it('offers only people with access to mention, assign or review', async () => {
      const s = await seed()
      expect(names(await getProductAudience(s.productId))).toEqual(['Ada', 'Cleo', 'Meg', 'Nia'])
      await s.restrict()
      expect(names(await getProductAudience(s.productId))).toEqual(['Ada', 'Cleo', 'Meg'])
      expect(names(await getReviewerPool(s.productId))).toEqual(['Ada', 'Cleo', 'Meg'])
      // Each product keeps its own list.
      const both = await getProductAudiences([s.productId, s.openId])
      expect(names(both.get(s.productId)!)).toEqual(['Ada', 'Cleo', 'Meg'])
      expect(names(both.get(s.openId)!)).toEqual(['Ada', 'Cleo', 'Meg', 'Nia'])
      await archiveProduct(s.productId, s.actor)
      expect(await getProductAudience(s.productId)).toEqual([])
    })

    it('lists the creator alone for a product outside any workspace, and nobody twice', async () => {
      const s = await seed()
      await db.insert(organizationMembers).values({ organizationId: s.orgId, userId: s.meg, role: 'editor', joinedAt: new Date() })
      expect(names(await getProductAudience(s.productId))).toEqual(['Ada', 'Cleo', 'Meg', 'Nia'])
      await db.update(products).set({ organizationId: null }).where(eq(products.id, s.productId))
      expect(names(await getProductAudience(s.productId))).toEqual(['Cleo'])
    })
  })

  describe(`who is notified about a restricted product (${label})`, () => {
    afterEach(() => { vi.unstubAllGlobals() })

    it('drops a mention of someone without access', async () => {
      const s = await seed()
      await s.restrict()
      const { mentions } = await s.comment([s.nia, s.meg, s.ada])
      expect([...mentions].sort()).toEqual([s.meg, s.ada].sort())
      expect(await s.stored(s.nia)).toEqual([])
      expect(await s.stored(s.meg)).toEqual(['comment.mention'])
      expect(await s.stored(s.ada)).toEqual(['comment.mention'])
    })

    it('stops telling owners, managers, assignees, reviewers and thread authors who lost access', async () => {
      const s = await seed()
      // Nia and Meg hold the same ties to the product; then only Nia loses access.
      await setAssetOwners(s.assetId, [s.nia, s.meg])
      for (const userId of [s.nia, s.meg]) await addProductMember({ productId: s.productId, userId, responsibility: 'eng_manager' }, { id: s.ada })
      const thread = await addComment({ subjectType: 'code_plan', subjectId: s.planId, body: 'First' }, { id: s.nia })
      await addComment({ subjectType: 'code_plan', subjectId: s.planId, body: 'Second', parentId: thread.id }, { id: s.meg })
      await s.restrict()
      await db.delete(notifications)

      const base = { productId: s.productId, assetId: s.assetId, type: 'bug' as const, description: '', severity: 'high' as const, tags: [] }
      const item = await createWorkItem({ ...base, title: 'Leak' }, s.cleo) // code owners and managers
      await s.comment([], thread.id) // everyone in the thread
      await requestReview({ subjectType: 'code_plan', subjectId: s.planId, reviewers: [{ userId: s.meg }] }, s.actor)
      for (const userId of [s.nia, s.meg]) {
        await updateWorkItem(item.id, { ownerId: userId }, s.actor)
        const task = await createTask({ codePlanId: s.planId, title: `For ${userId}`, description: '', priority: 'medium', tags: [] }, s.actor)
        await updateTask(task.id, { assigneeId: userId }, s.actor)
        await db.update(codePlans).set({ ownerId: userId }).where(eq(codePlans.id, s.planId))
        expect(await notifyPrMerged(s.planId, s.assetId, 'https://example.com/pr/1')).toBe(userId === s.meg ? 1 : 0)
      }
      await notifySyncImports({ id: randomUUID(), organizationId: s.orgId, name: 'GitHub' }, s.productId, [{ id: item.id, title: 'Imported' }])

      expect(await s.stored(s.nia)).toEqual([])
      expect(await s.stored(s.meg)).toEqual(expect.arrayContaining(
        ['comment.reply', 'pr.merged', 'review.requested', 'task.assigned', 'work_item.assigned', 'work_item.created']))
    })

    it('sends no email to someone without access', async () => {
      const s = await seed()
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{"id":"x"}', { status: 200 })))
      await saveEmailChannel(s.orgId, { apiKey: 're_test_1234567890abcdef', fromAddress: 'CodePlans <notify@example.com>' }, { id: s.ada })
      await s.restrict()
      const item = await createWorkItem({ productId: s.productId, type: 'bug', title: 'Leak', description: '', severity: 'high', tags: [] }, s.cleo)
      await updateWorkItem(item.id, { ownerId: s.nia }, s.actor)
      await updateWorkItem(item.id, { ownerId: s.meg }, s.actor)
      const sent = await db.select().from(notificationDeliveries).where(eq(notificationDeliveries.organizationId, s.orgId))
      expect(sent.map((d) => d.target)).toEqual([s.meg])
    })

    it('tells them again once access is back', async () => {
      const s = await seed()
      await s.restrict()
      await grantProductAccess(s.productId, s.nia, s.actor)
      await s.comment([s.nia])
      expect(await s.stored(s.nia)).toEqual(['comment.mention'])
    })
  })

  describe(`what lists show about a restricted or archived product (${label})`, () => {
    it('leaves it out of the product switcher', async () => {
      const s = await seed()
      expect(names(await getProductOptions(s.nia))).toEqual(['Open', 'Secret'])
      await s.restrict()
      expect(names(await getProductOptions(s.nia))).toEqual(['Open'])
      for (const id of [s.ada, s.cleo, s.meg]) expect(names(await getProductOptions(id))).toEqual(['Open', 'Secret'])
      expect(await getProductOptions(s.olga)).toEqual([])
      await archiveProduct(s.productId, s.actor)
      for (const id of [s.ada, s.cleo, s.meg, s.nia]) expect(names(await getProductOptions(id))).toEqual(['Open'])
    })

    it('leaves its events out of the activity feed', async () => {
      const s = await seed()
      const feed = async (userId: string) => (await getActivityFeed(userId)).map((a) => a.description)
      await createWorkItem({ productId: s.productId, type: 'bug', title: 'Leak', description: '', severity: 'high', tags: [] }, s.cleo)
      await createWorkItem({ productId: s.openId, type: 'bug', title: 'Typo', description: '', severity: 'low', tags: [] }, s.cleo)
      expect((await feed(s.nia)).sort()).toEqual(['Leak', 'Typo'])
      await s.restrict()
      expect(await feed(s.nia)).toEqual(['Typo'])
      expect(await getActivityFeed(s.nia, 15, { productId: s.productId })).toEqual([])
      for (const id of [s.ada, s.cleo, s.meg]) expect((await feed(id)).sort()).toEqual(['Leak', 'Typo'])
      await archiveProduct(s.productId, s.actor)
      expect(await feed(s.meg)).toEqual(['Typo'])
    })

    it('shows a deleted product\'s events to admins and whoever caused them only', async () => {
      const s = await seed()
      await s.restrict()
      await createWorkItem({ productId: s.productId, type: 'bug', title: 'Leak', description: '', severity: 'high', tags: [] }, s.meg)
      await deleteProduct(s.productId, s.actor)
      const feed = async (userId: string) => (await getActivityFeed(userId)).map((a) => a.description).sort()
      expect(await feed(s.ada)).toEqual(['Leak', 'Secret'])
      expect(await feed(s.cleo)).toEqual(['Secret'])
      expect(await feed(s.meg)).toEqual(['Leak'])
      expect(await feed(s.nia)).toEqual([])
    })

    it('hides notifications stored before access was removed, and brings them back with it', async () => {
      const s = await seed()
      await s.comment([s.nia, s.meg])
      expect(await countUnread(s.nia)).toBe(1)
      await s.restrict()
      expect(await listNotifications(s.nia, { includeDone: true })).toEqual([])
      expect(await countUnread(s.nia)).toBe(0)
      expect(await listNotifications(s.meg)).toHaveLength(1)
      // Archiving is not a loss of access: what people were told stays readable.
      await archiveProduct(s.productId, s.actor)
      expect(await countUnread(s.meg)).toBe(1)
      await db.update(products).set({ archivedAt: null }).where(eq(products.id, s.productId))
      await grantProductAccess(s.productId, s.nia, s.actor)
      expect((await listNotifications(s.nia)).map((n) => n.eventType)).toEqual(['comment.mention'])
    })

    it('keeps notifications that are about no product', async () => {
      const s = await seed()
      const [integration] = await db.insert(integrations).values({ organizationId: s.orgId, provider: 'github', name: 'GitHub', config: {} }).returning()
      await db.insert(notifications).values({ userId: s.ada, eventType: 'integration.error', subjectType: 'integration', subjectId: integration.id, reason: 'admin', title: 'GitHub failed to sync', url: '/integrations' })
      expect(await countUnread(s.ada)).toBe(1)
      expect(await listNotifications(s.ada)).toHaveLength(1)
    })

    it('leaves its name out of a person\'s mutes without dropping the mute', async () => {
      const s = await seed()
      await setMuted(s.nia, 'product', s.productId, true)
      await setMuted(s.nia, 'asset', s.assetId, true)
      await setMuted(s.nia, 'product', s.openId, true)
      expect(names(await listMutes(s.nia))).toEqual(['API', 'Open', 'Secret'])
      await s.restrict()
      expect(names(await listMutes(s.nia))).toEqual(['Open'])
      await grantProductAccess(s.productId, s.nia, s.actor)
      expect(names(await listMutes(s.nia))).toEqual(['API', 'Open', 'Secret'])
    })
  })
}
