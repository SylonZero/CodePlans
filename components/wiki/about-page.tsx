import Link from 'next/link'
import { buildMap, plural } from '@/lib/wiki/atlas'
import {
  awaitsReview,
  inactiveStatuses,
  wikiHref,
  type WikiData,
} from '@/lib/wiki/model'
import { WikiMarkdown } from './markdown'
import { ActivityList, DocumentList } from './views'

/** The product in words: its description, content that belongs to no asset, and what changed lately. */
export function AboutPage({ data }: { data: WikiData }) {
  const slug = data.product.slug
  const assets = buildMap(data).reduce((n, l) => n + l.assets.length, 0)
  const awaiting = data.documents.filter(awaitsReview)
  const placeholders = awaiting.filter((d) => d.placeholder).length
  const loose = data.documents.filter(
    (d) => !d.associations.length && !inactiveStatuses.has(d.status),
  )
  const facts: [number, string][] = [
    [assets, 'Assets'],
    [
      data.documents.filter((d) => d.kind === 'capability' && d.status === 'active').length,
      'Core features',
    ],
    [
      data.documents.filter((d) => d.kind === 'spec' && !inactiveStatuses.has(d.status)).length,
      'Specs',
    ],
    [
      data.documents.filter((d) => d.kind === 'plan' && d.status === 'active').length,
      'Active plans',
    ],
  ]
  return (
    <div className="wiki-page wiki-page-narrow">
      <h1>About {data.product.name}</h1>
      {data.product.description.trim() ? (
        <WikiMarkdown body={data.product.description} slug={slug} imported={{}} />
      ) : (
        <p className="wiki-none">This product has no description yet.</p>
      )}
      <dl className="wiki-facts">
        {facts.map(([n, label]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n}</dd>
          </div>
        ))}
      </dl>
      {awaiting.length > 0 && (
        <Link className="wiki-callout" href={wikiHref(slug, { view: 'review' })}>
          {plural(awaiting.length, 'document is', 'documents are')} awaiting
          review
          {placeholders
            ? `, ${plural(placeholders, 'source reference')} without content`
            : ''}
        </Link>
      )}
      {loose.length > 0 && (
        <section className="wiki-block">
          <h2>Not tied to an asset</h2>
          <DocumentList data={data} docs={loose} />
          {loose.length > 8 && (
            <Link
              className="wiki-more"
              href={wikiHref(slug, { view: 'documents' })}
            >
              Browse all content
            </Link>
          )}
        </section>
      )}
      <section className="wiki-block">
        <h2>Recent changes</h2>
        <ActivityList data={data} />
        <Link className="wiki-more" href={wikiHref(slug, { view: 'changes' })}>
          Full history
        </Link>
      </section>
    </div>
  )
}
