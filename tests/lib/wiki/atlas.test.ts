import { describe, it, expect } from 'vitest'
import {
  buildMap,
  featureIndex,
  featureView,
  layerLabel,
  neighboursOf,
  registerOf,
  tilesOf,
  topicView,
} from '@/lib/wiki/atlas'
import { firstParagraph } from '@/lib/wiki/model'
import { asset, capability, item, plan, spec, wiki } from './fixtures'

const tab = (data: ReturnType<typeof wiki>, assetId: string, id: string) =>
  registerOf(data, assetId).find((t) => t.id === id)!

describe('the map', () => {
  it('stacks layers from apps down, puts unknown layers last and hides archived assets', () => {
    const data = wiki({
      assets: [
        asset('db', { layer: 'data' }),
        asset('ml', { layer: 'Models' }),
        asset('web', { layer: 'frontend' }),
        asset('old', { layer: 'backend', archived: true }),
      ],
      dependencies: [
        { sourceAssetId: 'web', targetAssetId: 'db', description: null },
        { sourceAssetId: 'web', targetAssetId: 'old', description: null },
        { sourceAssetId: 'web', targetAssetId: 'web', description: null },
      ],
    })
    const layers = buildMap(data)
    expect(layers.map((l) => l.label)).toEqual(['Apps', 'Data', 'Models'])
    expect(layers[0].assets[0]).toMatchObject({ uses: ['db'], usedBy: [] })
    expect(layers[1].assets[0].usedBy).toEqual(['web'])
    expect(layerLabel(' Backend ')).toBe('Services')
  })

  it("counts an asset's own open work by kind, and only active plans", () => {
    const data = wiki({
      assets: [asset('web'), asset('api')],
      documents: [
        item('1', 'web', { type: 'bug' }),
        item('2', 'web', { type: 'enhancement' }),
        item('3', 'web', { type: 'tech_debt', status: 'resolved' }),
        item('4', 'web', { type: 'ux', status: 'wont_fix' }),
        // Someone else's item that this asset merely shows up in.
        item('5', 'api', { associations: ['api', 'web'] }),
        plan('p', ['web']),
        plan('q', ['web'], { status: 'draft' }),
      ],
    })
    const web = buildMap(data)
      .flatMap((l) => l.assets)
      .find((a) => a.id === 'web')!
    expect(web.mix).toEqual({ bug: 1, ux: 0, debt: 0, feature: 1 })
    expect(web).toMatchObject({ open: 2, plans: 1, major: false })
  })

  it('lists neighbours once, with the reason on the connection', () => {
    const data = wiki({
      assets: [asset('web'), asset('api'), asset('gone', { archived: true })],
      dependencies: [
        { sourceAssetId: 'web', targetAssetId: 'api', description: 'Reads plans' },
        { sourceAssetId: 'web', targetAssetId: 'api', description: 'Reads plans' },
        { sourceAssetId: 'web', targetAssetId: 'gone', description: null },
      ],
    })
    expect(neighboursOf(data, 'web').uses).toMatchObject([
      { id: 'api', note: 'Reads plans' },
    ])
    expect(neighboursOf(data, 'api').usedBy).toHaveLength(1)
  })
})

describe('core features and topics', () => {
  const base = () =>
    wiki({
      assets: [asset('web'), asset('api')],
      documents: [
        capability('edit', 'web', { title: 'Plan editor', area: 'Plan Editor' }),
        item('area', 'web', { area: 'plan_editor' }),
        item('linked', 'web', { related: ['spec:s'], severity: 'critical' }),
        item('elsewhere', 'api', { area: 'plan editor' }),
        item('other', 'web', {}),
        spec('s', ['web'], { area: 'plan-editor' }),
        plan('p', ['web'], { related: ['work-item:area'] }),
      ],
    })

  it('gives a feature the work in its area or linked to its specs, on its own asset only', () => {
    const data = base()
    const view = featureView(
      data,
      data.documents.find((d) => d.key === 'capability:edit')!,
    )
    expect(view.open.map((r) => r.key)).toEqual([
      'work-item:linked',
      'work-item:area',
    ])
    expect(view.specs.map((s) => s.key)).toEqual(['spec:s'])
    expect(view.plans.map((p) => p.key)).toEqual(['plan:p'])
    expect(view.basis).toContain('Plan Editor')
    expect(tilesOf(data, 'web')).toMatchObject([
      { name: 'Plan editor', kind: 'feature', open: 2, plans: 1 },
    ])
  })

  it('tells the history of a feature by month, newest first', () => {
    const data = base()
    const doc = data.documents.find((d) => d.key === 'capability:edit')!
    doc.deliveries = [
      { id: 'a', kind: 'introduced', summary: 'First', date: '2026-01-05T00:00:00Z', workItemKey: 'work-item:gone' },
      { id: 'b', kind: 'improved', summary: 'Second', date: '2026-03-01T00:00:00Z', planKey: 'plan:p', planTitle: 'Plan p' },
      { id: 'c', kind: 'improved', summary: 'Third', date: '2026-03-20T00:00:00Z' },
    ]
    const { history } = featureView(data, doc)
    expect(history.map((m) => [m.month, m.entries.map((e) => e.title)])).toEqual([
      ['March 2026', ['Third', 'Second']],
      ['January 2026', ['First']],
    ])
    expect(history[0].entries[1].links).toEqual([
      { label: 'Plan p', href: '/plans/p' },
    ])
    // The item was deleted, so there is nothing to open.
    expect(history[1].entries[0]).toMatchObject({ label: 'Introduced', href: undefined })
  })

  it('groups uncovered work of three or more into topics, ignoring generic tags', () => {
    const docs = ['1', '2', '3'].map((id) =>
      item(id, 'web', { tags: ['billing', 'backend', 'bug', 'web'], severity: id === '2' ? 'high' : 'low' }),
    )
    const data = wiki({
      assets: [asset('web')],
      documents: [...docs, item('4', 'web', { tags: ['lonely'] })],
    })
    expect(tilesOf(data, 'web')).toMatchObject([
      { key: 'topic:billing', name: 'Billing', kind: 'topic', open: 3, summary: 'Next: Item 2' },
    ])
    expect(topicView(data, 'web', 'billing')!.open[0].key).toBe('work-item:2')
    expect(topicView(data, 'web', 'billing')!.basis).toBeUndefined()
    expect(topicView(data, 'web', 'backend')).toBeNull()
    data.documents.pop()
    data.documents.pop()
    expect(topicView(data, 'web', 'billing')).toBeNull()
  })

  it('keeps removed features off the asset and out of search, but still readable', () => {
    const data = wiki({
      assets: [asset('web'), asset('old', { archived: true })],
      documents: [
        capability('gone', 'web', { status: 'removed' }),
        capability('kept', 'web', {}),
        capability('hidden', 'old', {}),
      ],
    })
    expect(tilesOf(data, 'web').map((t) => t.key)).toEqual(['capability:kept'])
    expect(featureIndex(data).map((f) => f.key)).toEqual(['capability:kept'])
    expect(featureView(data, data.documents[0]).removed).toBe(true)
  })
})

describe('the work register', () => {
  it('sorts open work by urgency and names the feature it belongs to', () => {
    const data = wiki({
      assets: [asset('web')],
      documents: [
        capability('edit', 'web', { title: 'Plan editor', area: 'editor' }),
        item('low', 'web', { type: 'bug', severity: 'low' }),
        item('crit', 'web', { type: 'ux', severity: 'critical', area: 'editor' }),
        item('debt', 'web', { type: 'tech_debt', severity: 'high' }),
        item('feat', 'web', { type: 'feature', status: 'in_progress' }),
        item('done', 'web', { type: 'bug', status: 'resolved' }),
      ],
    })
    const bugs = tab(data, 'web', 'bugs')
    expect(bugs).toMatchObject({ count: 2, note: '1 critical, 0 high' })
    expect(bugs.rows[0]).toMatchObject({
      key: 'work-item:crit',
      href: '/work-items/crit',
      chip: 'Plan editor',
      icon: 'ux',
    })
    expect(tab(data, 'web', 'debt').note).toBe('1 high')
    expect(tab(data, 'web', 'features')).toMatchObject({ note: '1 started' })
    expect(tab(data, 'web', 'delivered').rows.map((r) => r.key)).toEqual([
      'work-item:done',
    ])
  })

  it('counts active plans and lists drafts after them, and points out delivered specs still in draft', () => {
    const data = wiki({
      assets: [asset('web')],
      documents: [
        plan('draft', ['web'], { status: 'draft' }),
        plan('live', ['web'], { tasks: { done: 2, total: 5 }, release: 'v2' }),
        plan('done', ['web'], { status: 'completed' }),
        spec('s', ['web'], { status: 'draft', delivery: 'delivered' }),
        spec('old', ['web'], { status: 'superseded' }),
      ],
    })
    const plans = tab(data, 'web', 'plans')
    expect(plans).toMatchObject({ count: 1, note: '1 draft' })
    expect(plans.rows).toMatchObject([
      { key: 'plan:live', chip: 'v2', tasks: { done: 2, total: 5 } },
      { key: 'plan:draft', chip: 'Draft', note: 'No tasks' },
    ])
    expect(tab(data, 'web', 'specs')).toMatchObject({
      count: 1,
      note: '1 delivered, still draft',
    })
  })
})

describe('firstParagraph', () => {
  it('skips headings, lists and code to reach the first prose', () => {
    expect(
      firstParagraph('# Title\n\n- one\n- two\n\n```sh\nrun\n```\n\nA **bold** `claim`.\n\nMore.', 100),
    ).toBe('A bold claim.')
    expect(firstParagraph('## Title\nText right under it.', 100)).toBe('Text right under it.')
    expect(firstParagraph('', 100)).toBe('')
    expect(firstParagraph('one two three', 7)).toBe('one two…')
  })
})
