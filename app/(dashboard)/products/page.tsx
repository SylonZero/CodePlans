import Link from 'next/link'
import { authAdapter } from '@/lib/auth'
import { canEditProduct } from '@/lib/db/authz'
import { getProducts } from '@/lib/db/queries'
import type { Product } from '@/lib/types'
import { getProductScope } from '@/lib/product-scope'
import { plainText } from '@/lib/wiki/model'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Plus, Package, FileCode2, Box, Archive } from 'lucide-react'
import { ProductCardMenu } from './product-card-menu'
import { ProductCreateDialog } from '@/components/product-create-dialog'
import { AddProductCard } from './add-product-card'

export default async function ProductsPage() {
  const user = await authAdapter.getUser()
  if (!user) return null

  const scope = await getProductScope()
  const allProducts = await getProducts(user.id, scope ?? undefined, { includeArchived: true })
  const products = allProducts.filter((p) => !p.archivedAt)
  const archivedProducts = allProducts.filter((p) => p.archivedAt)
  const editable = await Promise.all(products.map((p) => canEditProduct(user.id, p.id)))

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Products</h1>
          <p className="text-muted-foreground">Manage your products and their assets</p>
        </div>
        <ProductCreateDialog
          trigger={
            <Button>
              <Plus className="mr-2 h-4 w-4" />
              New Product
            </Button>
          }
        />
      </div>

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        {products.map((product, i) => (
          <ProductCard key={product.id} product={product} canEdit={editable[i]} />
        ))}

        <AddProductCard />
      </div>

      {archivedProducts.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-4 text-muted-foreground">
            <Archive className="h-4 w-4" />
            <h2 className="text-sm font-medium">Archived products</h2>
            <Badge variant="secondary">{archivedProducts.length}</Badge>
          </div>
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3 opacity-70">
            {archivedProducts.map((product) => (
              <ProductCard key={product.id} product={product} canEdit={false} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function ProductCard({ product, canEdit }: { product: Product; canEdit: boolean }) {
  return (
    <Card className="group bg-card border-border hover:border-muted-foreground/30 transition-colors">
      <CardHeader className="flex flex-row items-start justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
            <Package className="h-5 w-5 text-muted-foreground" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">
                <Link href={`/products/${product.slug}`} className="hover:text-accent transition-colors">
                  {product.name}
                </Link>
              </CardTitle>
              {product.archivedAt && <Badge variant="secondary" className="text-xs">Archived</Badge>}
            </div>
            <p className="text-sm text-muted-foreground line-clamp-1">{plainText(product.description)}</p>
          </div>
        </div>
        <ProductCardMenu
          canEdit={canEdit}
          product={{
            id: product.id,
            slug: product.slug,
            name: product.name,
            description: product.description,
            tags: product.tags,
            archivedAt: product.archivedAt,
            assetCount: product.assetCount,
            planCount: product.planCount,
            releaseCount: product.releaseCount,
            workItemCount: product.workItemCount,
            specCount: product.specCount,
          }}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {product.tags.slice(0, 3).map((tag) => (
            <Badge key={tag} variant="secondary" className="text-xs">{tag}</Badge>
          ))}
          {product.tags.length > 3 && (
            <Badge variant="secondary" className="text-xs">+{product.tags.length - 3}</Badge>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border">
          <div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Box className="h-4 w-4" />
              <span>Assets</span>
            </div>
            <div className="mt-1">
              <span className="text-lg font-semibold">{product.assetCount}</span>
            </div>
          </div>
          <div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <FileCode2 className="h-4 w-4" />
              <span>Plans</span>
            </div>
            <div className="mt-1">
              <span className="text-lg font-semibold">{product.activePlanCount}</span>
              <span className="text-sm text-muted-foreground"> active</span>
            </div>
          </div>
        </div>

        <div className="flex gap-2 pt-2">
          <Button variant="outline" size="sm" className="flex-1" asChild>
            <Link href={`/products/${product.slug}`}>View Assets</Link>
          </Button>
          <Button variant="outline" size="sm" className="flex-1" asChild>
            <Link href={`/plans?product=${product.id}`}>View Plans</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
