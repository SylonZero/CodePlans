import { cache } from 'react'
import { cookies } from 'next/headers'
import { authAdapter } from '@/lib/auth'
import { getProductOptions } from '@/lib/db/queries'
import { PRODUCT_SCOPE_COOKIE } from '@/lib/product-scope-cookie'

/** The products the signed-in person can switch between. */
export const getScopeOptions = cache(async () => {
  const user = await authAdapter.getUser()
  return user ? getProductOptions(user.id) : []
})

/**
 * Returns the currently selected product id, or null if the user is
 * scoped to "All Products". The cookie outlives the product being archived or
 * the user losing access to it; the scope is then "All Products" too, matching
 * what the switcher shows.
 */
export async function getProductScope(): Promise<string | null> {
  const cookieStore = await cookies()
  const id = cookieStore.get(PRODUCT_SCOPE_COOKIE)?.value
  if (!id) return null
  return (await getScopeOptions()).some((p) => p.id === id) ? id : null
}
