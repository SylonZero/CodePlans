// What the Wiki's map, asset and feature pages show, worked out from the
// product's records. Pure functions: no database, no React.
import type { WorkItemType } from '@/lib/types'
import {
  firstParagraph,
  inactiveStatuses,
  plainText,
  wikiHref,
  type WikiAsset,
  type WikiData,
  type WikiDocument,
} from './model'

export type WorkKind = 'bug' | 'ux' | 'debt' | 'feature'
export type Mix = Record<WorkKind, number>
export const WORK_KINDS: [WorkKind, string][] = [
  ['bug', 'Bugs'],
  ['ux', 'UX'],
  ['debt', 'Tech debt'],
  ['feature', 'Features to build'],
]
const KIND_OF: Record<WorkItemType, WorkKind> = {
  bug: 'bug',
  ux: 'ux',
  tech_debt: 'debt',
  feature: 'feature',
  enhancement: 'feature',
}

/** Layers from what people open down to what it runs on. Other names follow, A to Z. */
const LAYERS: [string, string, string][] = [
  ['frontend', 'Apps', 'What people open'],
  ['edge', 'Entry points', 'Where requests come in'],
  ['backend', 'Services', 'Work behind the APIs'],
  ['domain', 'Domain', 'Business rules'],
  ['shared', 'Shared', 'Used across the product'],
  ['data', 'Data', 'Where state lives'],
  ['infra', 'Infrastructure', 'What it runs on'],
]

export type AssetLink = {
  id: string
  name: string
  type: string
  href: string
  open: number
  note?: string
}
export type MapAsset = AssetLink & {
  layer: string
  health: string
  /** Plain text, first part of the description. */
  summary: string
  mix: Mix
  /** Active plans. */
  plans: number
  uses: string[]
  usedBy: string[]
  /** Holds a lot of open work, or much of the product relies on it. */
  major: boolean
}
export type MapLayer = {
  key: string
  label: string
  hint: string
  assets: MapAsset[]
}

export type Row = {
  key: string
  title: string
  /** The real record in CodePlans. */
  href: string
  icon: WorkKind | 'plan' | 'spec'
  chip?: string
  inProgress?: boolean
  severity?: string
  tasks?: { done: number; total: number }
  /** Right-hand text when there is no severity or progress. */
  note?: string
}
export type RegisterTab = {
  id: 'bugs' | 'debt' | 'features' | 'plans' | 'specs' | 'delivered'
  label: string
  count: number
  note: string
  empty: string
  rows: Row[]
}

/** A core feature from the record, or a topic: work grouped by area and tags. */
export type Tile = {
  key: string
  kind: 'feature' | 'topic'
  name: string
  summary: string
  href: string
  mix: Mix
  open: number
  done: number
  plans: number
}
export type HistoryEntry = {
  id: string
  title: string
  href?: string
  icon: WorkKind
  /** "Introduced" or "Improved"; topics have none. */
  label?: string
  links: { label: string; href: string }[]
  /** Receipt text, when it names something since deleted. */
  receipt?: string
}
export type FeatureView = {
  tile: Tile
  /** What puts an open item on a core feature's page, in words. */
  basis?: string
  removed: boolean
  plans: Row[]
  open: Row[]
  history: { month: string; entries: HistoryEntry[] }[]
  specs: (Row & { version?: number })[]
}

const OPEN = new Set(['open', 'planned', 'in_progress'])
const SEVERITY = ['critical', 'high', 'medium', 'low']
const DELIVERY = {
  delivered: 'Delivered',
  in_flight: 'Being built',
  not_started: 'Not started',
}
const DAY = new Intl.DateTimeFormat('en', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const MONTH = new Intl.DateTimeFormat('en', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})
const words = (value: string) => value.replaceAll('_', ' ')
const capital = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1)
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`
const isOpen = (d: WikiDocument) => OPEN.has(d.status)
const kindOf = (d: WikiDocument): WorkKind =>
  d.work ? KIND_OF[d.work.type] : 'feature'
const newestFirst = (a: WikiDocument, b: WikiDocument) =>
  b.updatedAt.localeCompare(a.updatedAt)
const mostUrgentFirst = (a: WikiDocument, b: WikiDocument) =>
  SEVERITY.indexOf(a.work!.severity) - SEVERITY.indexOf(b.work!.severity) ||
  a.createdAt.localeCompare(b.createdAt)
const touches = (d: WikiDocument, assetId: string) =>
  d.associations.some((a) => a.assetId === assetId)

function mixOf(items: WikiDocument[]): Mix {
  const mix: Mix = { bug: 0, ux: 0, debt: 0, feature: 0 }
  for (const i of items) mix[kindOf(i)]++
  return mix
}

/** The asset's own work items, without the ones nobody will do. */
function itemsOf(data: WikiData, assetId: string) {
  return data.documents.filter(
    (d) =>
      d.kind === 'work-item' &&
      d.assetId === assetId &&
      !inactiveStatuses.has(d.status),
  )
}

export const layerKey = (layer: string) => layer.trim().toLowerCase()
export function layerLabel(layer: string) {
  return (
    LAYERS.find(([key]) => key === layerKey(layer))?.[1] ??
    capital(layer.trim())
  )
}

export function buildMap(data: WikiData): MapLayer[] {
  const slug = data.product.slug
  const live = data.assets.filter((a) => !a.archived)
  const ids = new Set(live.map((a) => a.id))
  const edges = data.dependencies.filter(
    (e) =>
      ids.has(e.sourceAssetId) &&
      ids.has(e.targetAssetId) &&
      e.sourceAssetId !== e.targetAssetId,
  )
  const active = data.documents.filter(
    (d) => d.kind === 'plan' && d.status === 'active',
  )
  const nodes = live.map((a): MapAsset => {
    const open = itemsOf(data, a.id).filter(isOpen)
    const uses = [
      ...new Set(
        edges
          .filter((e) => e.sourceAssetId === a.id)
          .map((e) => e.targetAssetId),
      ),
    ]
    const usedBy = [
      ...new Set(
        edges
          .filter((e) => e.targetAssetId === a.id)
          .map((e) => e.sourceAssetId),
      ),
    ]
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      layer: layerKey(a.layer),
      health: a.health,
      href: wikiHref(slug, { asset: a.id }),
      summary: firstParagraph(
        data.documents.find((d) => d.key === `asset:${a.id}`)?.body ?? '',
        240,
      ),
      mix: mixOf(open),
      open: open.length,
      plans: active.filter((p) => touches(p, a.id)).length,
      uses,
      usedBy,
      major: open.length >= 25 || usedBy.length >= 6,
    }
  })
  const known = LAYERS.map(([key]) => key)
  const custom = [...new Set(nodes.map((n) => n.layer))]
    .filter((l) => !known.includes(l))
    .sort()
  return [
    ...LAYERS,
    ...custom.map((l): [string, string, string] => [l, capital(l), '']),
  ]
    .map(([key, label, hint]) => ({
      key,
      label,
      hint,
      assets: nodes
        .filter((n) => n.layer === key)
        .sort(
          (a, b) =>
            b.open +
              4 * b.usedBy.length -
              (a.open + 4 * a.usedBy.length) || a.name.localeCompare(b.name),
        ),
    }))
    .filter((l) => l.assets.length)
}

/** What uses an asset and what it relies on, each with the reason recorded on the connection. */
export function neighboursOf(data: WikiData, assetId: string) {
  const link = (id: string, note: string | null): AssetLink | null => {
    const a = data.assets.find((x) => x.id === id && !x.archived)
    return a && id !== assetId
      ? {
          id,
          name: a.name,
          type: a.type,
          href: wikiHref(data.product.slug, { asset: id }),
          open: itemsOf(data, id).filter(isOpen).length,
          note: note || undefined,
        }
      : null
  }
  const once = (links: (AssetLink | null)[]) =>
    [
      ...new Map(
        links.filter((l): l is AssetLink => !!l).map((l) => [l.id, l]),
      ).values(),
    ].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name))
  return {
    usedBy: once(
      data.dependencies
        .filter((e) => e.targetAssetId === assetId)
        .map((e) => link(e.sourceAssetId, e.description)),
    ),
    uses: once(
      data.dependencies
        .filter((e) => e.sourceAssetId === assetId)
        .map((e) => link(e.targetAssetId, e.description)),
    ),
  }
}

// ── Core features and topics ─────────────────────────────────────────────────

const normal = (value: string | null | undefined) =>
  (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/\/+$/, '')

type Group = {
  tile: Tile
  doc?: WikiDocument
  open: WikiDocument[]
  done: WikiDocument[]
  plans: WikiDocument[]
  specs: WikiDocument[]
}

function featureGroup(
  data: WikiData,
  doc: WikiDocument,
  items: WikiDocument[],
): Group {
  const area = normal(doc.area)
  const deliveredFrom = new Set(
    doc.deliveries?.map((d) => d.specKey).filter(Boolean),
  )
  const specs = data.documents.filter(
    (d) =>
      d.kind === 'spec' &&
      (deliveredFrom.has(d.key) ||
        (!!area &&
          normal(d.area) === area &&
          touches(d, doc.assetId!) &&
          !inactiveStatuses.has(d.status))),
  )
  const specKeys = new Set(specs.map((s) => s.key))
  const mine = items.filter(
    (i) =>
      (!!area && normal(i.area) === area) ||
      i.related.some((k) => specKeys.has(k)),
  )
  const open = mine.filter(isOpen)
  return {
    doc,
    open,
    done: mine.filter((i) => !isOpen(i)),
    specs,
    plans: plansFor(data, doc.assetId!, open, specKeys),
    tile: {
      key: doc.key,
      kind: 'feature',
      name: doc.title,
      summary: plainText(doc.body),
      href: wikiHref(data.product.slug, { doc: doc.key }),
      mix: mixOf(open),
      open: open.length,
      done: doc.deliveries?.length ?? 0,
      plans: 0,
    },
  }
}

function plansFor(
  data: WikiData,
  assetId: string,
  open: WikiDocument[],
  specKeys: Set<string>,
) {
  const openKeys = new Set(open.map((i) => i.key))
  return data.documents.filter(
    (d) =>
      d.kind === 'plan' &&
      d.status === 'active' &&
      touches(d, assetId) &&
      d.related.some((k) => openKeys.has(k) || specKeys.has(k)),
  )
}

// Tags that say what kind of work something is, or when, rather than what it is about.
const GENERIC =
  /^(v?\d+(\.\d+)*.*|(phase|round|tier|wave|sprint|milestone|q[1-4])-?.*|bugs?|features?|enhancements?|ux|ui|tech-debt|debt|qa.*|follow-?(up|on)s?|cleanup|polish|backend|frontend|preview|production|migration|performance|refactor(ing)?|testing|tests?|security|regression|latency|docs?|documentation)$/
const TOPIC_MIN = 3
const TILES = 8

/** Groups items by the area or tag most of them share, largest group first. Each item goes to one group. */
function topicGroups(
  data: WikiData,
  asset: WikiAsset,
  items: WikiDocument[],
  limit: number,
): Group[] {
  const own = new Set([
    normal(asset.name),
    ...normal(asset.name).split('-'),
    normal(data.product.name),
  ])
  const labels = (i: WikiDocument) =>
    [
      ...new Set(
        // The document's tags also hold its type and severity.
        [
          i.area,
          ...i.tags.filter(
            (t) => t !== i.work?.type && t !== i.work?.severity,
          ),
        ].map(normal),
      ),
    ].filter((l) => l && !GENERIC.test(l) && !own.has(l))
  let rest = items.map((item) => ({ item, labels: labels(item) }))
  const groups: Group[] = []
  while (groups.length < limit) {
    const counts = new Map<string, number>()
    for (const r of rest)
      for (const l of r.labels) counts.set(l, (counts.get(l) ?? 0) + 1)
    const [best] = [...counts].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )
    if (!best || best[1] < TOPIC_MIN) break
    const label = best[0]
    const mine = rest
      .filter((r) => r.labels.includes(label))
      .map((r) => r.item)
    rest = rest.filter((r) => !r.labels.includes(label))
    const open = mine.filter(isOpen).sort(mostUrgentFirst)
    groups.push({
      open,
      done: mine.filter((i) => !isOpen(i)),
      specs: data.documents.filter(
        (d) =>
          d.kind === 'spec' &&
          normal(d.area) === label &&
          touches(d, asset.id) &&
          !inactiveStatuses.has(d.status),
      ),
      plans: plansFor(data, asset.id, open, new Set()),
      tile: {
        key: `topic:${label}`,
        kind: 'topic',
        name: /[/.]/.test(label) ? label : capital(label.replaceAll('-', ' ')),
        // Nobody described a topic, so its most urgent item stands in.
        summary: open[0] ? `Next: ${open[0].title}` : 'Nothing open.',
        href: wikiHref(data.product.slug, { asset: asset.id, topic: label }),
        mix: mixOf(open),
        open: open.length,
        done: mine.length - open.length,
        plans: 0,
      },
    })
  }
  return groups
}

function groupsOf(data: WikiData, asset: WikiAsset): Group[] {
  const items = itemsOf(data, asset.id)
  const features = data.documents
    .filter(
      (d) =>
        d.kind === 'capability' &&
        d.assetId === asset.id &&
        d.status === 'active',
    )
    .map((d) => featureGroup(data, d, items))
    .sort(
      (a, b) =>
        b.tile.open + b.tile.done - (a.tile.open + a.tile.done) ||
        a.tile.name.localeCompare(b.tile.name),
    )
  const covered = new Set(
    features.flatMap((g) => [
      ...[...g.open, ...g.done].map((i) => i.key),
      ...(g.doc!.deliveries ?? []).map((d) => d.workItemKey),
    ]),
  )
  const topics = topicGroups(
    data,
    asset,
    items.filter((i) => !covered.has(i.key)),
    TILES - features.length,
  )
  return [...features, ...topics].map((g) => ({
    ...g,
    tile: { ...g.tile, plans: g.plans.length },
  }))
}

/** An asset's tiles: its core features, then topics for work none of them covers. */
export function tilesOf(data: WikiData, assetId: string): Tile[] {
  const asset = data.assets.find((a) => a.id === assetId)
  return asset ? groupsOf(data, asset).map((g) => g.tile) : []
}

function itemRow(i: WikiDocument, tiles: Map<string, string>): Row {
  return {
    key: i.key,
    title: i.title,
    href: i.editUrl,
    icon: kindOf(i),
    chip: tiles.get(i.key),
    inProgress: i.status === 'in_progress',
    ...(isOpen(i)
      ? { severity: i.work?.severity }
      : { note: DAY.format(new Date(i.updatedAt)) }),
  }
}
function planRow(p: WikiDocument): Row {
  return {
    key: p.key,
    title: p.title,
    href: p.editUrl,
    icon: 'plan',
    chip: p.status === 'draft' ? 'Draft' : p.release,
    ...(p.tasks?.total ? { tasks: p.tasks } : { note: 'No tasks' }),
  }
}
function specRow(s: WikiDocument): Row & { version?: number } {
  return {
    key: s.key,
    title: s.title,
    href: s.editUrl,
    icon: 'spec',
    chip: capital(words(s.status)),
    note: s.delivery ? DELIVERY[s.delivery] : undefined,
    version: s.version,
  }
}

function urgency(items: WikiDocument[]) {
  const n = (severity: string) =>
    items.filter((i) => i.work?.severity === severity).length
  const critical = n('critical'),
    high = n('high')
  if (critical) return `${critical} critical, ${high} high`
  return high ? `${high} high` : items.length ? 'None urgent' : 'None open'
}

/** Everything recorded against an asset, one tab per question a reader has. */
export function registerOf(data: WikiData, assetId: string): RegisterTab[] {
  const asset = data.assets.find((a) => a.id === assetId)!
  const inTile = new Map<string, string>()
  for (const g of groupsOf(data, asset))
    for (const i of [...g.open, ...g.done])
      if (!inTile.has(i.key)) inTile.set(i.key, g.tile.name)
  const items = itemsOf(data, assetId)
  const open = items.filter(isOpen).sort(mostUrgentFirst)
  const done = items.filter((i) => !isOpen(i)).sort(newestFirst)
  const of = (...kinds: WorkKind[]) =>
    open.filter((i) => kinds.includes(kindOf(i)))
  const bugs = of('bug', 'ux'),
    debt = of('debt'),
    features = of('feature')
  const linked = data.documents.filter((d) => touches(d, assetId))
  const plans = (status: string) =>
    linked
      .filter((d) => d.kind === 'plan' && d.status === status)
      .sort(newestFirst)
  const active = plans('active'),
    drafts = plans('draft')
  const specs = linked
    .filter((d) => d.kind === 'spec' && !inactiveStatuses.has(d.status))
    .sort(newestFirst)
  const behind = specs.filter(
    (s) => s.status === 'draft' && s.delivery === 'delivered',
  ).length
  const started = features.filter((i) => i.status === 'in_progress').length
  const row = (i: WikiDocument) => itemRow(i, inTile)
  return [
    {
      id: 'bugs',
      label: 'Bugs and UX',
      count: bugs.length,
      note: urgency(bugs),
      empty: 'No open bugs or UX issues on this asset.',
      rows: bugs.map(row),
    },
    {
      id: 'debt',
      label: 'Tech debt',
      count: debt.length,
      note: urgency(debt),
      empty: 'No open tech debt on this asset.',
      rows: debt.map(row),
    },
    {
      id: 'features',
      label: 'Features to build',
      count: features.length,
      note: features.length
        ? started
          ? `${started} started`
          : 'None started'
        : 'None open',
      empty: 'No features waiting on this asset.',
      rows: features.map(row),
    },
    {
      id: 'plans',
      label: 'Plans in flight',
      count: active.length,
      note: drafts.length ? plural(drafts.length, 'draft') : 'No drafts',
      empty: 'No active or draft plans target this asset.',
      rows: [...active, ...drafts].map(planRow),
    },
    {
      id: 'specs',
      label: 'Specs',
      count: specs.length,
      note: behind
        ? `${behind} delivered, still draft`
        : specs.length
          ? `${specs.filter((s) => s.delivery === 'delivered').length} delivered`
          : 'None linked',
      empty: 'No specs are linked to this asset.',
      rows: specs.map(specRow),
    },
    {
      id: 'delivered',
      label: 'Delivered',
      count: done.length,
      note: done[0]
        ? `Latest ${DAY.format(new Date(done[0].updatedAt))}`
        : 'Nothing yet',
      empty: 'No work has been resolved on this asset yet.',
      rows: done.map(row),
    },
  ]
}

function byMonth(dated: { date: string; entry: HistoryEntry }[]) {
  const months: FeatureView['history'] = []
  for (const { date, entry } of [...dated].sort((a, b) =>
    b.date.localeCompare(a.date),
  )) {
    const month = MONTH.format(new Date(date))
    if (months.at(-1)?.month === month) months.at(-1)!.entries.push(entry)
    else months.push({ month, entries: [entry] })
  }
  return months
}

function viewOf(data: WikiData, g: Group): FeatureView {
  const byKey = new Map(data.documents.map((d) => [d.key, d]))
  const deliveries = (g.doc?.deliveries ?? []).map((d) => {
    const item = d.workItemKey ? byKey.get(d.workItemKey) : undefined
    const link = (key: string | null | undefined, label: string | undefined) =>
      key && label && byKey.has(key)
        ? [{ label, href: byKey.get(key)!.editUrl }]
        : []
    return {
      date: d.date,
      entry: {
        id: d.id,
        title: d.summary,
        href: item?.editUrl,
        icon: item ? kindOf(item) : ('feature' as const),
        label: d.kind === 'introduced' ? 'Introduced' : 'Improved',
        links: [
          ...link(d.planKey, d.planTitle),
          ...link(d.releaseKey, d.release),
          ...link(
            d.specKey,
            d.specVersion ? `Spec v${d.specVersion}` : 'Spec',
          ),
        ],
        receipt: d.receipt,
      },
    }
  })
  const none = new Map<string, string>()
  return {
    tile: { ...g.tile, plans: g.plans.length },
    basis: g.doc
      ? g.doc.area
        ? `Open work on this asset in the area “${g.doc.area}”, or linked to one of the specs listed here.`
        : 'Open work on this asset linked to one of the specs listed here. Give the feature an area to match more.'
      : undefined,
    removed: g.doc?.status === 'removed',
    plans: g.plans.map(planRow),
    open: [...g.open].sort(mostUrgentFirst).map((i) => itemRow(i, none)),
    history: byMonth(
      g.doc
        ? deliveries
        : g.done.map((i) => ({
            date: i.updatedAt,
            entry: {
              id: i.key,
              title: i.title,
              href: i.editUrl,
              icon: kindOf(i),
              links: [],
            },
          })),
    ),
    specs: g.specs.map(specRow),
  }
}

/** A core feature's page. Works for removed ones too, which have no tile on the asset. */
export function featureView(data: WikiData, doc: WikiDocument): FeatureView {
  return viewOf(data, featureGroup(data, doc, itemsOf(data, doc.assetId!)))
}

/** A topic's page, or null when the asset no longer has that topic. */
export function topicView(
  data: WikiData,
  assetId: string,
  topic: string,
): FeatureView | null {
  const asset = data.assets.find((a) => a.id === assetId)
  const group =
    asset &&
    groupsOf(data, asset).find((g) => g.tile.key === `topic:${topic}`)
  return group ? viewOf(data, group) : null
}

/** Every recorded core feature on a live asset, for the search palette. */
export function featureIndex(data: WikiData) {
  const live = new Map(
    data.assets.filter((a) => !a.archived).map((a) => [a.id, a.name]),
  )
  return data.documents
    .filter(
      (d) =>
        d.kind === 'capability' &&
        d.status === 'active' &&
        live.has(d.assetId!),
    )
    .map((d) => ({
      key: d.key,
      name: d.title,
      asset: live.get(d.assetId!)!,
      href: wikiHref(data.product.slug, { doc: d.key }),
    }))
}
