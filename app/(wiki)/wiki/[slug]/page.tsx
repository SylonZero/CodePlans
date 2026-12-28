import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { authAdapter } from '@/lib/auth'
import { getProducts } from '@/lib/db/queries'
import { getWikiProduct } from '@/lib/db/wiki'
import { awaitsReview, firstParagraph, wikiHref } from '@/lib/wiki/model'
import {
  buildMap,
  featureIndex,
  featureView,
  tilesOf,
  topicView,
} from '@/lib/wiki/atlas'
import { AboutPage } from '@/components/wiki/about-page'
import { AssetPage } from '@/components/wiki/asset-page'
import { FeaturePage } from '@/components/wiki/feature-page'
import { WikiFrame, type Crumb } from '@/components/wiki/frame'
import { ChangesPage, LibraryPage } from '@/components/wiki/library'
import { ProductMap } from '@/components/wiki/product-map'
import { DocumentReader } from '@/components/wiki/views'

export const dynamic = 'force-dynamic'
type Props = {
  params: Promise<{ slug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}
export async function generateMetadata({ params }: Props) {
  const { slug } = await params
  return {
    title: `${slug} · CodePlans Wiki`,
    robots: { index: false, follow: false },
  }
}

export default async function WikiProduct({ params, searchParams }: Props) {
  const user = await authAdapter.getUser()
  if (!user) redirect('/login')
  const { slug } = await params,
    raw = await searchParams
  const read = (k: string) =>
    typeof raw[k] === 'string' ? (raw[k] as string) : ''
  const assetId = read('asset'),
    docKey = read('doc'),
    topic = read('topic'),
    // 'triage' was the old import-triage view; imports now sit in review.
    view = read('view') === 'triage' ? 'review' : read('view')
  const filters = {
    q: read('q').slice(0, 250),
    assetId,
    kind: read('kind'),
    status: read('status'),
    since: read('since'),
    area: read('area'),
    archived: read('archived') === '1',
    page: Number.parseInt(read('page'), 10) || 1,
  }
  const [data, products] = await Promise.all([
    getWikiProduct(slug, user.id),
    getProducts(user.id),
  ])
  if (!data) notFound()
  const asset = data.assets.find((a) => a.id === assetId),
    doc = data.documents.find((d) => d.key === docKey)
  if ((assetId && !asset) || (docKey && !doc)) notFound()

  const layers = buildMap(data)
  const listing =
    view === 'documents' ||
    view === 'review' ||
    !!(
      filters.q ||
      filters.kind ||
      filters.status ||
      filters.since ||
      filters.area
    )
  const feature = doc?.kind === 'capability' ? doc : undefined
  const topicPage =
    asset && topic && !doc && !listing
      ? topicView(data, asset.id, topic)
      : undefined
  // Topics come and go with the work they group; its asset is the next best page.
  if (topicPage === null) redirect(wikiHref(slug, { asset: assetId }))

  // The asset the reader is inside, for the sidebar and breadcrumb.
  const insideId =
    (feature?.assetId ??
      (doc?.kind === 'asset' ? doc.id : doc ? undefined : asset?.id)) ||
    undefined
  const inside = data.assets.find((a) => a.id === insideId)
  const tiles = inside ? tilesOf(data, inside.id) : []

  let content: React.ReactNode
  let page: string | undefined
  let tile: string | undefined
  const crumbs: Crumb[] = []
  const crumbAsset = (link: boolean) => {
    if (inside)
      crumbs.push({
        label: inside.name,
        href: link ? wikiHref(slug, { asset: inside.id }) : undefined,
      })
  }
  if (feature) {
    const v = featureView(data, feature)
    tile = v.tile.key
    crumbAsset(true)
    crumbs.push({ label: feature.title })
    content = (
      <FeaturePage
        view={v}
        doc={feature}
        assetId={feature.assetId!}
        slug={slug}
        siblings={tiles}
      />
    )
  } else if (doc) {
    if (doc.kind !== 'asset') {
      page = 'documents'
      crumbs.push({
        label: 'All content',
        href: wikiHref(slug, { view: 'documents' }),
      })
    }
    crumbs.push({ label: doc.title })
    content = <DocumentReader data={data} doc={doc} />
  } else if (listing) {
    page = view === 'review' ? 'review' : 'documents'
    crumbAsset(true)
    crumbs.push({
      label: page === 'review' ? 'Awaiting review' : 'All content',
    })
    content = (
      <LibraryPage data={data} view={page as 'review' | 'documents'} asset={asset} filters={filters} />
    )
  } else if (view === 'changes') {
    page = 'changes'
    crumbAsset(true)
    crumbs.push({ label: 'Recent changes' })
    content = (
      <ChangesPage
        data={data}
        asset={asset}
        limit={Math.max(20, Number.parseInt(read('limit'), 10) || 20)}
      />
    )
  } else if (view === 'about') {
    page = 'about'
    crumbs.push({ label: 'About' })
    content = <AboutPage data={data} />
  } else if (topicPage && asset) {
    tile = topicPage.tile.key
    crumbAsset(true)
    crumbs.push({ label: topicPage.tile.name })
    content = (
      <FeaturePage
        view={topicPage}
        assetId={asset.id}
        slug={slug}
        siblings={tiles}
      />
    )
  } else if (asset) {
    crumbAsset(false)
    content = <AssetPage data={data} asset={asset} />
  } else {
    page = 'map'
    content = layers.length ? (
      <ProductMap
        name={data.product.name}
        intro={firstParagraph(data.product.description, 180)}
        about={wikiHref(slug, { view: 'about' })}
        layers={layers}
      />
    ) : (
      <div className="wiki-page">
        <h1>{data.product.name}</h1>
        <p className="wiki-lead">
          This product has no assets yet. Add its apps, services, libraries and
          data stores, and they appear here as a map.
        </p>
        <Link className="wiki-button wiki-start" href={`/products/${slug}`}>
          Add assets in CodePlans
        </Link>
      </div>
    )
  }

  return (
    <WikiFrame
      product={{ id: data.product.id, name: data.product.name, slug }}
      products={products.map((p) => ({ name: p.name, slug: p.slug }))}
      crumbs={crumbs}
      layers={layers.map((l) => ({
        key: l.key,
        label: l.label,
        assets: l.assets.map((a) => ({
          id: a.id,
          name: a.name,
          href: a.href,
          open: a.open,
        })),
      }))}
      at={{ page, assetId: page ? undefined : inside?.id, tile }}
      tiles={tiles.map((t) => ({ key: t.key, name: t.name, href: t.href }))}
      counts={{
        documents: data.documents.length,
        review: data.documents.filter(awaitsReview).length,
      }}
      features={featureIndex(data).map((f) => ({ ...f, hint: f.asset }))}
      viewKey={[page, docKey || assetId, topic].join('|')}
    >
      {content}
    </WikiFrame>
  )
}
