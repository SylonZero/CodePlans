import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AssetPage } from '@/components/wiki/asset-page'
import { FeaturePage } from '@/components/wiki/feature-page'
import { layoutMap, routeMap } from '@/components/wiki/product-map'
import { buildMap, featureView, tilesOf } from '@/lib/wiki/atlas'
import { about, asset, capability, item, wiki } from '../lib/wiki/fixtures'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/wiki/demo',
  useSearchParams: () => new URLSearchParams(),
}))

const depends = (...pairs: [string, string][]) =>
  pairs.map(([sourceAssetId, targetAssetId]) => ({
    sourceAssetId,
    targetAssetId,
    description: null,
  }))

describe('map layout', () => {
  const data = wiki({
    assets: [
      asset('web', { layer: 'frontend' }),
      asset('admin', { layer: 'frontend' }),
      asset('kit', { layer: 'frontend' }),
      asset('api', { layer: 'backend' }),
      asset('db', { layer: 'data' }),
    ],
    dependencies: depends(['web', 'api'], ['api', 'db'], ['web', 'db'], ['admin', 'web']),
  })
  const layers = buildMap(data)

  it('draws a diagram when every layer fits side by side, and wraps compact tiles when not', () => {
    expect(layoutMap(layers, 1100).roomy).toBe(true)
    const narrow = layoutMap(layers, 340)
    expect(narrow.roomy).toBe(false)
    expect(narrow.routes.size).toBe(0)
    for (const { x, w } of narrow.boxes.values()) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(341)
    }
  })

  it('never overlaps tiles', () => {
    for (const width of [300, 700, 1100, 1800]) {
      const boxes = [...layoutMap(layers, width).boxes.values()]
      boxes.forEach((a, i) =>
        boxes.slice(i + 1).forEach((b) =>
          expect(
            a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
          ).toBe(true),
        ),
      )
    }
  })

  it('routes a line that skips a layer through a gap, not behind the tile in between', () => {
    const { boxes } = layoutMap(layers, 1100)
    const routes = routeMap(layers, boxes)
    expect(routes.has('web:api')).toBe(false)
    expect(routes.has('api:db')).toBe(false)
    const api = boxes.get('api')!
    // The straight run beside the row the line passes.
    const run = Number(routes.get('web:db')!.match(/ L([\d.]+),/)![1])
    expect(run < api.x || run > api.x + api.w).toBe(true)
  })

  it('dips under a tile that sits between two connected tiles in one layer', () => {
    const [apps] = layers
    const [first, , last] = apps.assets
    const linked = [
      { ...apps, assets: apps.assets.map((a) => ({ ...a, uses: a.id === first.id ? [last.id] : [] })) },
    ]
    const { boxes, routes } = layoutMap(linked, 1100)
    const [, y, dip] = routes
      .get(`${first.id}:${last.id}`)!
      .match(/^M[\d.]+,([\d.]+) C[\d.]+,([\d.]+)/)!
      .map(Number)
    expect(y).toBe(boxes.get(first.id)!.h)
    expect(dip).toBeGreaterThan(y)
  })
})

describe('wiki pages', () => {
  const data = wiki({
    assets: [asset('web', { name: 'Web app' }), asset('api', { name: 'API' })],
    dependencies: depends(['web', 'api']),
    documents: [
      capability('edit', 'web', { title: 'Plan editor', area: 'editor', body: 'Write a plan.', verified: { at: '2026-12-01T10:00:00.000Z', commit: '1a2b3c4d5e6f7a8b' } }),
      item('1', 'web', { title: 'Undo is lost', area: 'editor' }),
      about('web', 'Where people plan.'),
      about('api'),
    ],
  })

  it('shows an asset with its features, neighbours and register, and opens the real records', () => {
    const html = renderToStaticMarkup(
      createElement(AssetPage, { data, asset: data.assets[0] }),
    )
    for (const text of ['Web app', 'Where people plan.', 'Plan editor', 'Relies on 1', 'API', 'Work register', 'Undo is lost'])
      expect(html).toContain(text)
    expect(html).toContain('href="/work-items/1"')
    expect(html).toContain('href="/wiki/demo?doc=capability%3Aedit"')
  })

  it('invites a record when an asset has no core features', () => {
    const html = renderToStaticMarkup(
      createElement(AssetPage, { data, asset: data.assets[1] }),
    )
    expect(html).toContain('No core features recorded yet')
  })

  it('shows what is next for a feature and how it got here', () => {
    const doc = data.documents[0]
    const html = renderToStaticMarkup(
      createElement(FeaturePage, {
        view: featureView(data, doc),
        doc,
        assetId: 'web',
        slug: 'demo',
        siblings: tilesOf(data, 'web'),
      }),
    )
    for (const text of ['Plan editor', 'Write a plan.', 'Undo is lost', 'How it got here', 'Checked against the code', '1a2b3c4d5e6f'])
      expect(html).toContain(text)
  })
})
