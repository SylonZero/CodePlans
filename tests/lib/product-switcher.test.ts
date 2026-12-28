import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'

const request = vi.hoisted(() => ({ userId: '', scope: undefined as string | undefined }))
vi.mock('@/lib/auth', () => ({
  authAdapter: { getUser: async () => (request.userId ? { id: request.userId, email: 'someone@test.local' } : null) },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (request.scope ? { value: request.scope } : undefined) }),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }))

import { runMigrations, seedFixtures, clearTables, F } from '../helpers/db'
import { db } from '@/lib/db'
import { organizationMembers, productAccessGrants, products, users } from '@/lib/db/schema'
import { archiveProduct } from '@/lib/db/mutations'
import { setProductAccessRestricted } from '@/lib/db/product-access'
import { getProductScope } from '@/lib/product-scope'
import DashboardLayout from '@/app/(dashboard)/layout'

const MEG = 'user-meg-s' // editor who keeps her grant
const CLEO = 'user-cleo-s' // editor who created the product, without a grant

/** What the layout hands the app shell for one person. */
async function shell(userId: string, scope?: string) {
  request.userId = userId
  request.scope = scope
  const element = (await DashboardLayout({ children: null })) as unknown as {
    props: { products: { name: string }[]; selectedProductId: string | null }
  }
  return { products: element.props.products.map((p) => p.name), selected: element.props.selectedProductId }
}

beforeAll(runMigrations)
beforeEach(async () => {
  await seedFixtures()
  await db.insert(users).values([MEG, CLEO].map((id) => ({ id, email: `${id}@test.local`, name: id, role: 'editor' as const, organizationId: F.org, featureFlags: {} })))
  await db.insert(organizationMembers).values([MEG, CLEO].map((userId) => ({ organizationId: F.org, userId, role: 'editor' as const, joinedAt: new Date() })))
  await db.update(products).set({ creatorId: CLEO }).where(eq(products.id, F.productShared))
})
afterEach(clearTables)

async function restrictToMeg() {
  await setProductAccessRestricted(F.productShared, true, { id: F.alice })
  for (const userId of [F.alice, F.bob, CLEO]) {
    await db.delete(productAccessGrants).where(and(eq(productAccessGrants.productId, F.productShared), eq(productAccessGrants.userId, userId)))
  }
}

describe('the product switcher', () => {
  it('lists a restricted product only for people who can open it', async () => {
    expect((await shell(F.bob)).products).toEqual(['Shared Product'])
    await restrictToMeg()
    expect((await shell(F.bob)).products).toEqual([]) // no access
    expect((await shell(MEG)).products).toEqual(['Shared Product']) // on the list
    expect((await shell(F.alice)).products).toEqual(['Shared Product']) // org owner
    expect((await shell(CLEO)).products).toEqual(['Shared Product']) // creator
  })

  it('leaves out an archived product for everyone', async () => {
    await archiveProduct(F.productShared, { id: F.alice })
    for (const id of [F.alice, F.bob, MEG, CLEO]) expect((await shell(id)).products).toEqual([])
  })
})

describe('the saved product scope', () => {
  it('holds while the person can see the product', async () => {
    expect(await shell(F.bob, F.productShared)).toEqual({ products: ['Shared Product'], selected: F.productShared })
    expect(await getProductScope()).toBe(F.productShared)
  })

  it('falls back to all products when access is removed or the product is archived', async () => {
    await restrictToMeg()
    expect((await shell(F.bob, F.productShared)).selected).toBeNull()
    expect(await getProductScope()).toBeNull()
    expect((await shell(MEG, F.productShared)).selected).toBe(F.productShared)
    await archiveProduct(F.productShared, { id: F.alice })
    expect((await shell(MEG, F.productShared)).selected).toBeNull()
    expect(await getProductScope()).toBeNull()
  })

  it('ignores an unknown id and a signed-out request', async () => {
    expect((await shell(F.bob, 'not-a-product')).selected).toBeNull()
    request.userId = ''
    request.scope = F.productShared
    expect(await getProductScope()).toBeNull()
  })
})
