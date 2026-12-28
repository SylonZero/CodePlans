import Link from 'next/link'
import { WikiTime } from './time'
import { WikiMarkdown } from './markdown'
import { wikiOutline, sourceKey } from '@/lib/wiki/markdown'
import {
  awaitsReview,
  kindLabels,
  plainText,
  wikiHref,
  type WikiData,
  type WikiDocument,
} from '@/lib/wiki/model'

export function DocumentList({
  data,
  docs,
  limit = 8,
}: {
  data: WikiData
  docs: WikiDocument[]
  limit?: number
}) {
  return docs.length ? (
    <ul className="wiki-document-list">
      {docs.slice(0, limit).map((d) => (
        <li key={d.key}>
          <div className="wiki-list-top">
            <span className="wiki-kind">
              {kindLabels[d.kind]}
              {d.specType ? ` / ${d.specType}` : ''}
            </span>
            <span
              className={`wiki-state ${awaitsReview(d) ? 'wiki-review' : ''}`}
            >
              {d.placeholder
                ? 'Source reference'
                : d.reviewState === 'changes_requested'
                  ? 'Changes requested'
                  : d.reviewState
                    ? 'In review'
                    : d.status.replaceAll('_', ' ')}
            </span>
          </div>
          <Link href={wikiHref(data.product.slug, { doc: d.key })}>
            {d.title}
          </Link>
          <p>
            {plainText(d.body).slice(0, 170)}
            {d.body.length > 170 ? '…' : ''}
          </p>
          <div className="wiki-meta">
            {d.version && <span>Spec v{d.version} · </span>}
            {d.area && <span>{d.area} · </span>}
            <WikiTime value={d.updatedAt} />
          </div>
        </li>
      ))}
    </ul>
  ) : (
    <p className="wiki-empty">Nothing recorded here yet.</p>
  )
}
export function ActivityList({
  data,
  assetId,
  limit = 12,
}: {
  data: WikiData
  assetId?: string
  limit?: number
}) {
  const events = data.activity
    .filter((e) => !assetId || e.assetIds.includes(assetId))
    .slice(0, limit)
  return events.length ? (
    <ol className="wiki-timeline">
      {events.map((e) => (
        <li key={e.id}>
          <div className="wiki-meta">
            {e.kind.replaceAll('_', ' ')} · <WikiTime value={e.date} />
          </div>
          {e.kind.startsWith('spec_') ? (
            <details>
              <summary>
                {e.title} <span className="wiki-meta">({e.count} {e.count === 1 ? 'event' : 'events'})</span>
              </summary>
              <ul>
                {e.documentKeys.map((k) => {
                  const d = data.documents.find((d) => d.key === k)
                  return d ? (
                    <li key={k}>
                      <Link href={wikiHref(data.product.slug, { doc: k })}>
                        {d.title}
                      </Link>
                    </li>
                  ) : null
                })}
              </ul>
            </details>
          ) : (
            <Link
              href={wikiHref(data.product.slug, { doc: e.documentKeys[0] })}
            >
              {e.title}
            </Link>
          )}
        </li>
      ))}
    </ol>
  ) : (
    <p className="wiki-empty">No recorded activity yet.</p>
  )
}
export function DocumentReader({
  data,
  doc,
}: {
  data: WikiData
  doc: WikiDocument
}) {
  const slug = data.product.slug,
    outline = wikiOutline(doc.body),
    imported = Object.fromEntries(
      data.documents
        .filter((d) => d.kind === 'spec' && d.sourceUrl && !d.supersedes)
        .map((d) => [sourceKey(d.sourceUrl!), d.id]),
    )
  // One line per capability and version, however many deliveries named it.
  const receipts = [
    ...new Map(
      data.receipts
        .filter((r) => r.specId === doc.id)
        .map((r) => [`${r.capabilityKey}:${r.version}`, r]),
    ).values(),
  ]
  return (
    <div className="wiki-reading-layout">
      <article>
        <p className="wiki-eyebrow">
          {kindLabels[doc.kind]}
          {doc.specType ? ` / ${doc.specType}` : ''}
          {doc.area ? ` / ${doc.area}` : ''}
        </p>
        <h1>{doc.title}</h1>
        <div className="wiki-badges">
          <span className="wiki-state">{doc.status.replaceAll('_', ' ')}</span>
          {doc.version && <span>Spec revision {doc.version}</span>}
          {doc.reviewState && (
            <Link className="wiki-review" href={`${doc.editUrl}#review`}>
              {doc.reviewState === 'changes_requested' ? 'Changes requested' : 'In review'}
            </Link>
          )}
        </div>
        <div className="wiki-byline">
          <div>
            {doc.sourceType === 'git_import'
              ? 'Imported into CodePlans'
              : 'Created'}{' '}
            <WikiTime value={doc.createdAt} /> ·{' '}
            {doc.createdBy ?? 'Creator not recorded'}
            {doc.createdByKind === 'agent' ? ' via agent' : ''}
          </div>
          <div>
            Record updated <WikiTime value={doc.updatedAt} /> ·{' '}
            {doc.updatedBy ?? 'Editor not recorded'}
            {doc.updatedByKind === 'agent' ? ' via agent' : ''}
          </div>
          {doc.sourceType === 'git_import' && (
            <p>
              Import dates describe this CodePlans record, not the original
              document’s authorship or last edit.
            </p>
          )}
        </div>
        <div className="wiki-document-actions">
          <Link href={doc.editUrl}>Open / edit in CodePlans ↗</Link>
          {doc.sourceUrl && (
            <a href={doc.sourceUrl} rel="noreferrer">
              Original source ↗
            </a>
          )}
          <a href={wikiHref(slug, { doc: doc.key })}>Permanent link</a>
        </div>
        {doc.supersededBy && (
          <p className="wiki-callout">
            This approach was superseded.{' '}
            <Link href={wikiHref(slug, { doc: `spec:${doc.supersededBy}` })}>
              Read its replacement →
            </Link>
          </p>
        )}
        {doc.supersedes && (
          <p className="wiki-callout">
            <Link href={wikiHref(slug, { doc: `spec:${doc.supersedes}` })}>
              Previous approach →
            </Link>
          </p>
        )}
        <details className="wiki-mobile-toc">
          <summary>On this page</summary>
          <nav aria-label="Document sections on small screens">
            {outline.map((h) => (
              <a key={h.id} href={`#${h.id}`}>
                {h.text}
              </a>
            ))}
          </nav>
        </details>
        {doc.placeholder ? (
          <p className="wiki-callout">
            Source reference only. Content has not been imported; use the
            original source or update this spec in CodePlans.
          </p>
        ) : doc.body.trim() ? (
          <WikiMarkdown
            body={doc.body}
            sourceUrl={doc.kind === 'spec' ? doc.sourceUrl : undefined}
            slug={slug}
            imported={imported}
          />
        ) : (
          <p className="wiki-empty">No document body recorded.</p>
        )}
        {doc.kind === 'spec' && receipts.length > 0 && (
          <section className="wiki-section">
            <h2>Delivery receipts</h2>
            {receipts.map((r) => (
              <p key={`${r.capabilityKey}:${r.version}`}>
                <Link href={wikiHref(slug, { doc: r.capabilityKey })}>
                  {data.documents.find((d) => d.key === r.capabilityKey)?.title}
                </Link>{' '}
                · spec v{r.version} ·{' '}
                {data.assets.find((a) => a.id === r.assetId)?.name}
                {r.removed ? ' · removed since' : ''}
              </p>
            ))}
            <p className="wiki-caption">
              A receipt preserves the confirmed version. Historical spec bodies
              are not stored in v1.
            </p>
          </section>
        )}
      </article>
      <aside className="wiki-context">
        <p className="wiki-eyebrow">On this page</p>
        <nav aria-label="Document sections">
          {outline.map((h) => (
            <a
              key={h.id}
              href={`#${h.id}`}
              style={{ paddingLeft: Math.min(h.depth - 1, 3) * 10 }}
            >
              {h.text}
            </a>
          ))}
        </nav>
        <p className="wiki-eyebrow">Associated assets</p>
        {[...new Set(doc.associations.map((a) => a.assetId))].map((id) => (
          <div className="wiki-connection" key={id}>
            <Link href={wikiHref(slug, { asset: id })}>
              {data.assets.find((a) => a.id === id)?.name}
            </Link>
            <details>
              <summary>Why this appears here</summary>
              {doc.associations
                .filter((a) => a.assetId === id)
                .map((a, i) => (
                  <p key={i}>
                    {a.via ? (
                      <Link href={wikiHref(slug, { doc: a.via })}>
                        {a.label}
                      </Link>
                    ) : (
                      a.label
                    )}
                    {a.relationship ? ` · ${a.relationship}` : ''}
                  </p>
                ))}
            </details>
          </div>
        ))}
        {!doc.associations.length && (
          <p className="wiki-meta">
            Product-level content; no asset association.
          </p>
        )}
        <p className="wiki-eyebrow">Related content</p>
        <nav aria-label="Related content">
          {doc.related.map((k) => {
            const d = data.documents.find((d) => d.key === k)
            return d ? (
              <Link key={k} href={wikiHref(slug, { doc: k })}>
                <small>{kindLabels[d.kind]}</small>
                {d.title}
              </Link>
            ) : null
          })}
        </nav>
      </aside>
    </div>
  )
}
