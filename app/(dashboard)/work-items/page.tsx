import { authAdapter } from '@/lib/auth'
import { getWorkItems, getCodePlans, getProducts, getAssetOptions, getAssetDebtInfo } from '@/lib/db/queries'
import { getProductAudiences } from '@/lib/db/comments'
import { getProductScope } from '@/lib/product-scope'
import { WorkItemsClient } from './work-items-client'

export default async function WorkItemsPage() {
  const user = await authAdapter.getUser()
  if (!user) return null

  const scope = await getProductScope()

  const [items, plans, products, assetOptions, assetDebtInfo] = await Promise.all([
    getWorkItems(user.id, { productId: scope ?? undefined }),
    getCodePlans(user.id, { productId: scope ?? undefined }),
    getProducts(user.id), // all accessible products — create form needs the full list
    getAssetOptions(user.id),
    getAssetDebtInfo(user.id),
  ])

  const audiences = await getProductAudiences(products.map((p) => p.id))
  const membersByProduct = Object.fromEntries([...audiences].map(([id, people]) => [id, people.map((u) => ({ id: u.id, name: u.name }))]))

  const planList = plans
    .filter((p) => p.status === 'draft' || p.status === 'active')
    .map((p) => ({ id: p.id, title: p.title }))
  const productList = products.map((p) => ({ id: p.id, name: p.name }))

  return (
    <div className="space-y-8">
      <WorkItemsClient
        items={items}
        plans={planList}
        products={productList}
        assets={assetOptions}
        assetDebtInfo={assetDebtInfo}
        membersByProduct={membersByProduct}
        scopedProductId={scope}
        currentUserId={user.id}
      />
    </div>
  )
}
