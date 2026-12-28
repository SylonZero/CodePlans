import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import type { FeatureView, Tile } from '@/lib/wiki/atlas'
import type { WikiDocument } from '@/lib/wiki/model'
import { WikiMarkdown } from './markdown'
import { WikiRow } from './row'
import { WikiTime } from './time'

const OPEN_SHOWN = 12

/** A core feature or a topic: what it does, what is next, how it got here, its specs. */
export function FeaturePage({
  view,
  doc,
  assetId,
  slug,
  siblings,
}: {
  view: FeatureView
  /** The recorded core feature; a topic has none. */
  doc?: WikiDocument
  assetId: string
  slug: string
  siblings: Tile[]
}) {
  const { tile, plans, open, history, specs } = view
  return (
    <div className="wiki-page">
      <header className="wiki-feature-head">
        <h1>{tile.name}</h1>
        {!doc && <span className="wiki-tag">Topic</span>}
        {view.removed && <span className="wiki-tag">Removed</span>}
        <Link className="wiki-button" href={`/assets/${assetId}?tab=record`}>
          Open the record
          <ArrowUpRight size={14} aria-hidden />
        </Link>
      </header>
      {doc?.body.trim() ? (
        <div className="wiki-feature-about">
          <WikiMarkdown body={doc.body} slug={slug} imported={{}} />
        </div>
      ) : (
        <p className="wiki-feature-about wiki-none">
          {doc
            ? 'No description yet.'
            : 'Work on this asset that shares this area or tag. Nobody has recorded it as a core feature yet.'}
        </p>
      )}
      {siblings.length > 1 && (
        <nav className="wiki-siblings" aria-label="Other features of this asset">
          {siblings.map((t) => (
            <Link
              key={t.key}
              href={t.href}
              prefetch={false}
              aria-current={t.key === tile.key ? 'page' : undefined}
            >
              {t.name}
            </Link>
          ))}
        </nav>
      )}
      <div className="wiki-feature-cols">
        <div>
          <section className="wiki-block">
            <h2>Next</h2>
            {plans.map((p) => (
              <WikiRow key={p.key} row={p} />
            ))}
            {open.slice(0, OPEN_SHOWN).map((i) => (
              <WikiRow key={i.key} row={i} />
            ))}
            {open.length > OPEN_SHOWN && (
              <details className="wiki-rest">
                <summary className="wiki-more">Show all {open.length}</summary>
                {open.slice(OPEN_SHOWN).map((i) => (
                  <WikiRow key={i.key} row={i} />
                ))}
              </details>
            )}
            {!plans.length && !open.length && (
              <p className="wiki-none">Nothing open or in flight.</p>
            )}
            {view.basis && <p className="wiki-meta">{view.basis}</p>}
          </section>
          <section className="wiki-block">
            <h2>How it got here</h2>
            {history.length ? (
              <ol className="wiki-history">
                {history.map((m) => (
                  <li key={m.month}>
                    <h3>{m.month}</h3>
                    <ul>
                      {m.entries.map((e) => (
                        <li key={e.id}>
                          <i className={`wiki-fill-${e.icon}`} aria-hidden />
                          {e.label && <b>{e.label}</b>}{' '}
                          {e.href ? (
                            <a href={e.href} target="_blank" rel="noreferrer">
                              {e.title}
                            </a>
                          ) : (
                            e.title
                          )}
                          {(e.links.length > 0 || e.receipt) && (
                            <span className="wiki-meta">
                              {e.links.map((l) => (
                                <a
                                  key={l.href}
                                  href={l.href}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {l.label}
                                </a>
                              ))}
                              {e.receipt && <span>{e.receipt}</span>}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="wiki-none">No deliveries recorded.</p>
            )}
          </section>
        </div>
        <aside>
          <section className="wiki-block">
            <h2>Specs</h2>
            {specs.length ? (
              specs.map((s) => (
                <a
                  key={s.key}
                  className="wiki-spec"
                  href={s.href}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{s.title}</span>
                  <em>
                    {[s.chip, s.version && `v${s.version}`, s.note]
                      .filter(Boolean)
                      .join(', ')}
                  </em>
                </a>
              ))
            ) : (
              <p className="wiki-none">No specs linked.</p>
            )}
          </section>
          {doc && (
            <p className="wiki-meta">
              Recorded <WikiTime value={doc.createdAt} />
              {doc.createdBy && ` by ${doc.createdBy}`}
            </p>
          )}
          {doc?.verified && (
            <p className="wiki-meta">
              Checked against the code <WikiTime value={doc.verified.at} />
              {doc.verified.commit && (
                <>
                  {' at '}
                  <code>{doc.verified.commit.slice(0, 12)}</code>
                </>
              )}
            </p>
          )}
        </aside>
      </div>
    </div>
  )
}
