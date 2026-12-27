import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'

const session = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', () => ({
  authAdapter: { getUser: async () => ({ id: session.userId }) },
  signIn: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { runMigrations, clearTables, seedFixtures, F } from '../../helpers/db'
import { db } from '@/lib/db'
import { organizationMembers, products } from '@/lib/db/schema'
import { updateProductAction, updateProductDescriptionAction } from '@/app/(dashboard)/actions'

const product = () => db.query.products.findFirst({ where: eq(products.id, F.productShared) })

beforeAll(runMigrations)
beforeEach(async () => {
  await clearTables()
  await seedFixtures()
})

describe('updateProductDescriptionAction', () => {
  it('saves the markdown and leaves the other fields alone', async () => {
    session.userId = F.alice
    const before = await product()
    expect(await updateProductDescriptionAction(F.productShared, 'shared-product', '# New\n\n- a')).toBeUndefined()
    const after = await product()
    expect(after!.description).toBe('# New\n\n- a')
    expect(after!.name).toBe(before!.name)
    expect(after!.tags).toEqual(before!.tags)
  })

  it('lets an org admin who is not the creator save', async () => {
    session.userId = F.bob
    await db.update(organizationMembers).set({ role: 'admin' }).where(eq(organizationMembers.userId, F.bob))
    expect(await updateProductDescriptionAction(F.productShared, 'shared-product', 'From an admin')).toBeUndefined()
    expect((await product())!.description).toBe('From an admin')
  })

  it('tells an editor who is not the creator, instead of silently saving nothing', async () => {
    session.userId = F.bob
    const before = await product()
    expect(await updateProductDescriptionAction(F.productShared, 'shared-product', 'Nope'))
      .toEqual({ error: expect.stringContaining('creator') })
    expect((await product())!.description).toBe(before!.description)
  })

  it('reports a refused save from the Settings form too', async () => {
    session.userId = F.bob
    const fd = new FormData()
    for (const [k, v] of Object.entries({ name: 'Hacked', description: 'x', tags: '', slug: 'shared-product' })) fd.set(k, v)
    expect(await updateProductAction(F.productShared, fd)).toEqual({ error: expect.stringContaining('owner/admin') })
    expect((await product())!.name).not.toBe('Hacked')
  })

  it('rejects someone without access to the product', async () => {
    session.userId = F.carol
    await expect(updateProductDescriptionAction(F.productShared, 'shared-product', 'Nope')).rejects.toThrow()
  })
})
