import Link from 'next/link'
import { ArrowUpRight, CircleDashed, GitBranch } from 'lucide-react'
import {
  layerLabel,
  neighboursOf,
  plural,
  registerOf,
  tilesOf,
  type AssetLink,
  type Tile,
} from '@/lib/wiki/atlas'
import { wikiHref, type WikiAsset, type WikiData } from '@/lib/wiki/model'
import { AssetIcon, MixBar } from './icons'
import { WikiMarkdown } from './markdown'
import { WorkRegister } from './register'
import { WikiTime } from './time'
import { ActivityList } from './views'

const SHOWN = 8
const ROW = 42
const GUTTER = 54

/** One side of the neighbourhood: assets, with a line from each to the middle. */
function Neighbours({
  links,
  side,
}: {
  links: AssetLink[]
  side: 'usedby' | 'uses'
}) {
  const shown = links.slice(0, SHOWN),
    rest = links.slice(SHOWN)
  const height = shown.length * ROW - 8
  const chip = (a: AssetLink) => (
    <Link
      key={a.id}
      href={a.href}
      prefetch={false}
      title={a.note}
      className={`wiki-near wiki-near-${side}`}
    >
      <AssetIcon type={a.type} size={13} />
      <span>{a.name}</span>
      {a.open > 0 && (
        <em>
          {a.open}
          <span className="sr-only"> open</span>
        </em>
      )}
    </Link>
  )
  // Lines run left to right on both sides: into the asset, then out of it.
  const lines = (
    <svg
      width={GUTTER}
      height={height}
      viewBox={`0 0 ${GUTTER} ${height}`}
      aria-hidden
    >
      {shown.map((a, i) => {
        const y = i * ROW + 17
        const [from, to] = side === 'usedby' ? [y, height / 2] : [height / 2, y]
        return (
          <path
            key={a.id}
            d={`M0 ${from}C${GUTTER / 2} ${from} ${GUTTER / 2} ${to} ${GUTTER} ${to}`}
            className={`wiki-line-${side}`}
          />
        )
      })}
    </svg>
  )
  return (
    <section className={`wiki-side-${side}`}>
      <h2 className={`wiki-${side}`}>
        {side === 'usedby' ? 'Used by' : 'Relies on'} {links.length}
      </h2>
      <div className="wiki-near-rows">
        {side === 'uses' && lines}
        <div className="wiki-near-list">{shown.map(chip)}</div>
        {side === 'usedby' && lines}
      </div>
      {rest.length > 0 && (
        <details className="wiki-near-rest">
          <summary>and {rest.length} more</summary>
          <div className="wiki-near-list">{rest.map(chip)}</div>
        </details>
      )}
    </section>
  )
}

function FeatureTile({ tile, max }: { tile: Tile; max: number }) {
  return (
    <Link
      href={tile.href}
      prefetch={false}
      className={`wiki-feature wiki-feature-${tile.kind}`}
    >
      <b>{tile.name}</b>
      <p>{tile.summary || 'No description yet.'}</p>
      <span className="wiki-feature-foot">
        <MixBar mix={tile.mix} max={max} width={40} />
        <span>{tile.open} open</span>
        <span>{tile.done} delivered</span>
        {tile.plans > 0 && (
          <span className="wiki-feature-plans" title="Plans in flight">
            <GitBranch size={11} aria-hidden />
            {tile.plans}
            <span className="sr-only"> plans in flight</span>
          </span>
        )}
      </span>
    </Link>
  )
}

export function AssetPage({
  data,
  asset,
}: {
  data: WikiData
  asset: WikiAsset
}) {
  const slug = data.product.slug
  const overview = data.documents.find((d) => d.key === `asset:${asset.id}`)!
  const tiles = tilesOf(data, asset.id)
  const features = tiles.filter((t) => t.kind === 'feature')
  const topics = tiles.length - features.length
  const max = Math.max(1, ...tiles.map((t) => t.open))
  const { usedBy, uses } = neighboursOf(data, asset.id)
  const register = registerOf(data, asset.id)
  const delivered = register.find((t) => t.id === 'delivered')!.count
  const decisions = data.documents
    .filter(
      (d) =>
        (d.kind === 'note' && d.assetId === asset.id) ||
        d.key === `asset-notes:${asset.id}`,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return (
    <div className="wiki-page">
      <header className="wiki-asset-head">
        <span className="wiki-asset-icon">
          <AssetIcon type={asset.type} size={20} />
        </span>
        <div>
          <h1>{asset.name}</h1>
          <p className="wiki-asset-meta">
            <span>{layerLabel(asset.layer)}</span>
            <span className={`wiki-health wiki-health-${asset.health}`}>
              {asset.health}
            </span>
            {asset.archived ? (
              <span className="wiki-chip">Archived</span>
            ) : (
              asset.status !== 'active' && (
                <span className="wiki-chip">{asset.status}</span>
              )
            )}
            {asset.version && (
              <span title="Latest shipped version">{asset.version}</span>
            )}
            {asset.owners.length > 0 && (
              <span>Owned by {asset.owners.join(', ')}</span>
            )}
            {asset.repositoryUrl ? (
              <a href={asset.repositoryUrl} rel="noreferrer" target="_blank">
                <code>{asset.repoPath || 'Repository'}</code>
              </a>
            ) : (
              asset.repoPath && <code>{asset.repoPath}</code>
            )}
            {asset.documentationUrl && (
              <a href={asset.documentationUrl} rel="noreferrer" target="_blank">
                Documentation
              </a>
            )}
          </p>
        </div>
        <Link className="wiki-button" href={`/assets/${asset.id}`}>
          Open in CodePlans
          <ArrowUpRight size={14} aria-hidden />
        </Link>
      </header>
      {overview.body.trim() ? (
        <div className="wiki-asset-about">
          <WikiMarkdown body={overview.body} slug={slug} imported={{}} />
        </div>
      ) : (
        <p className="wiki-none">No description yet.</p>
      )}

      <div
        className="wiki-hood"
        data-usedby={usedBy.length > 0 || undefined}
        data-uses={uses.length > 0 || undefined}
      >
        {usedBy.length > 0 && <Neighbours links={usedBy} side="usedby" />}
        <section className="wiki-core">
          <h2>
            {features.length || !topics ? 'Core features' : 'Areas of work'}
            {topics > 0 && (
              <small>
                {features.length
                  ? 'Dashed: work grouped by topic, not recorded as a core feature'
                  : 'Work grouped by topic. No core features are recorded yet.'}
              </small>
            )}
          </h2>
          {tiles.length ? (
            <div
              className="wiki-features"
              data-cols={
                tiles.length < 5 ? tiles.length : tiles.length < 7 ? 3 : 4
              }
            >
              {tiles.map((t) => (
                <FeatureTile key={t.key} tile={t} max={max} />
              ))}
            </div>
          ) : (
            <div className="wiki-features-none">
              <CircleDashed size={18} aria-hidden />
              <b>No core features recorded yet</b>
              <p>
                {delivered
                  ? `${plural(delivered, 'delivered item')} could describe what this asset does.`
                  : 'Nothing has been delivered on this asset in CodePlans.'}
              </p>
              <Link href={`/assets/${asset.id}?tab=record`}>
                Open its record
              </Link>
            </div>
          )}
        </section>
        {uses.length > 0 && <Neighbours links={uses} side="uses" />}
      </div>

      <section className="wiki-block">
        <h2>Work register</h2>
        <WorkRegister key={asset.id} tabs={register} />
      </section>

      <div className="wiki-pair">
        <section className="wiki-block">
          <h2>Design decisions</h2>
          {decisions.length ? (
            <ul className="wiki-plain-list">
              {decisions.slice(0, 6).map((d) => (
                <li key={d.key}>
                  <Link href={wikiHref(slug, { doc: d.key })} prefetch={false}>
                    {d.kind === 'note' ? d.title : 'Notes'}
                  </Link>
                  <span className="wiki-meta">
                    <WikiTime value={d.createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="wiki-none">No design decisions recorded.</p>
          )}
          {decisions.length > 6 && (
            <Link
              className="wiki-more"
              href={wikiHref(slug, {
                view: 'documents',
                asset: asset.id,
                kind: 'note',
              })}
            >
              Show all
            </Link>
          )}
        </section>
        <section className="wiki-block">
          <h2>Recent changes</h2>
          <ActivityList data={data} assetId={asset.id} limit={6} />
          <Link
            className="wiki-more"
            href={wikiHref(slug, { view: 'changes', asset: asset.id })}
          >
            Full history
          </Link>
        </section>
      </div>
      <p className="wiki-meta">
        <Link href={wikiHref(slug, { view: 'documents', asset: asset.id })}>
          Search everything linked to this asset
        </Link>
      </p>
    </div>
  )
}
