import Link from 'next/link'
import {
  inactiveStatuses,
  kindLabels,
  searchWiki,
  wikiHref,
  wikiKinds,
  type WikiAsset,
  type WikiData,
} from '@/lib/wiki/model'
import { ActivityList } from './views'
import { WikiTime } from './time'

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = query.trim().split(/\s+/).filter(Boolean).slice(0, 20)
  if (!terms.length) return <>{text}</>
  const pattern = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'ig',
  )
  return (
    <>
      {text
        .split(pattern)
        .map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </>
  )
}
export type LibraryFilters = {
  q: string
  assetId: string
  kind: string
  status: string
  since: string
  area: string
  archived: boolean
  page: number
}

/** Every document, searchable and filtered; `review` keeps the ones waiting for a reviewer. */
export function LibraryPage({
  data,
  view,
  asset,
  filters,
}: {
  data: WikiData
  view: 'documents' | 'review'
  asset?: WikiAsset
  filters: LibraryFilters
}) {
  const slug = data.product.slug
  const { q, assetId, kind, status, since, area } = filters
  const results = searchWiki(data.documents, {
    ...filters,
    asset: assetId,
    awaitingReview: view === 'review',
  })
  const pages = Math.ceil(results.length / 20) || 1
  const page = Math.max(1, Math.min(pages, filters.page))
  const areas = [
    ...new Set(
      data.documents
        .filter(
          (d) => !assetId || d.associations.some((a) => a.assetId === assetId),
        )
        .map((d) => d.area)
        .filter((a): a is string => !!a),
    ),
  ].sort()
  const pageLink = (n: number) =>
    wikiHref(slug, {
      view,
      q,
      asset: assetId,
      kind,
      status,
      since,
      area,
      archived: filters.archived ? '1' : undefined,
      page: String(n),
    })
  return (
    <div className="wiki-page wiki-page-narrow">
      <p className="wiki-eyebrow">
        {view === 'review' ? 'Document readiness' : 'Product library'}
        {asset ? ` / ${asset.name}` : ''}
      </p>
      <h1>
        {view === 'review'
          ? 'Specs and plans awaiting review'
          : q
            ? `Search results`
            : 'Explore the documents'}
      </h1>
      <p className="wiki-lead">
        {view === 'review'
          ? 'These have an open review, or are specs in review that nobody has checked yet, such as fresh imports. Reviewers approve a specific version in CodePlans; an approval stops covering a spec or plan once its content changes.'
          : 'Search content, headings, areas, repository paths, and technical identifiers.'}
      </p>
      <details className="wiki-filter-disclosure">
        <summary>
          Filter by asset, content type, status, area, or date
          {[
            assetId,
            kind,
            status,
            since,
            area,
            filters.archived,
          ].filter(Boolean).length
            ? ` · ${[assetId, kind, status, since, area, filters.archived].filter(Boolean).length} applied`
            : ''}
        </summary>
        <form action={wikiHref(slug)} className="wiki-search-filters">
          <input
            type="hidden"
            name="view"
            value={view === 'review' ? view : 'documents'}
          />
          <label className="wiki-query-label">
            Search
            <input
              name="q"
              defaultValue={q}
              placeholder="Words, paths, or configuration names"
            />
          </label>
          <label>
            Asset
            <select name="asset" defaultValue={assetId}>
              <option value="">
                All assets & product-level content
              </option>
              {data.assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Content
            <select name="kind" defaultValue={kind}>
              <option value="">All types</option>
              {wikiKinds.map((k) => (
                <option key={k} value={k}>
                  {kindLabels[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select name="status" defaultValue={status}>
              <option value="">Current content</option>
              {[...new Set(data.documents.map((d) => d.status))]
                .sort()
                .map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll('_', ' ')}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Area
            <select name="area" defaultValue={area}>
              <option value="">All areas</option>
              {areas.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          <label>
            Modified since
            <input type="date" name="since" defaultValue={since} />
          </label>
          <label className="wiki-check">
            <input
              type="checkbox"
              name="archived"
              value="1"
              defaultChecked={filters.archived}
            />
            Include archived / superseded
          </label>
          <button>Apply filters</button>
          <Link href={wikiHref(slug, { view: view || 'documents' })}>
            Reset
          </Link>
        </form>
      </details>
      <p className="wiki-caption">
        {results.length} result{results.length === 1 ? '' : 's'}
        {q ? ` for “${q}”` : ''} · Showing{' '}
        {results.length ? (page - 1) * 20 + 1 : 0}–
        {Math.min(page * 20, results.length)}
      </p>
      <ul className="wiki-search-results">
        {results
          .slice((page - 1) * 20, page * 20)
          .map(({ document: d, excerpt }) => (
            <li key={d.key}>
              <div className="wiki-list-top">
                <span className="wiki-kind">
                  {kindLabels[d.kind]}
                  {d.version ? ` · Spec v${d.version}` : ''}
                </span>
                <span className="wiki-state">
                  {d.reviewState === 'changes_requested'
                    ? 'Changes requested'
                    : d.reviewState
                      ? 'In review'
                      : d.status.replaceAll('_', ' ')}
                </span>
              </div>
              <Link
                href={wikiHref(
                  slug,
                  d.kind === 'asset' ? { asset: d.id } : { doc: d.key },
                )}
              >
                <Highlight text={d.title} query={q} />
              </Link>
              <p>
                <Highlight text={excerpt} query={q} />
              </p>
              <div className="wiki-meta">
                {[
                  ...new Set(
                    d.associations.map(
                      (a) =>
                        data.assets.find((x) => x.id === a.assetId)
                          ?.name,
                    ),
                  ),
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Product-level'}{' '}
                · <WikiTime value={d.updatedAt} />
              </div>
            </li>
          ))}
      </ul>
      {!results.length && (
        <p className="wiki-empty">
          No matching content. Try fewer filters or include archived
          documents.
        </p>
      )}
      <nav className="wiki-pagination" aria-label="Search result pages">
        {page > 1 && <Link href={pageLink(page - 1)}>← Previous</Link>}
        <span>
          Page {page} of {Math.ceil(results.length / 20) || 1}
        </span>
        {page * 20 < results.length && (
          <Link href={pageLink(page + 1)}>Next →</Link>
        )}
      </nav>
    </div>
  )
}

/** What was recorded, newest first. */
export function ChangesPage({
  data,
  asset,
  limit,
}: {
  data: WikiData
  asset?: WikiAsset
  limit: number
}) {
  const total = data.activity.filter(
    (e) => !asset || e.assetIds.includes(asset.id),
  ).length
  return (
    <div className="wiki-page wiki-page-narrow">
      <h1>Recent changes{asset ? ` to ${asset.name}` : ''}</h1>
      <p className="wiki-lead">
        Decisions, completed work, shipped releases, and grouped spec
        associations. Import activity records when content arrived, not when it
        was originally written.
      </p>
      <ActivityList data={data} assetId={asset?.id} limit={limit} />
      {total > limit && (
        <Link
          className="wiki-more"
          href={wikiHref(data.product.slug, {
            view: 'changes',
            asset: asset?.id,
            limit: String(limit + 20),
          })}
        >
          Show more history
        </Link>
      )}
    </div>
  )
}
