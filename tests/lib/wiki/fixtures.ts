import type { WorkItemSeverity, WorkItemType } from '@/lib/types'
import type { WikiAsset, WikiData, WikiDocument, WikiKind } from '@/lib/wiki/model'

export const wiki = (patch: Partial<WikiData> = {}): WikiData => ({
  product: { id: 'p', name: 'Demo', slug: 'demo', description: '' },
  assets: [],
  documents: [],
  dependencies: [],
  activity: [],
  receipts: [],
  ...patch,
})
export const asset = (id: string, patch: Partial<WikiAsset> = {}): WikiAsset => ({
  id,
  name: id,
  type: 'app',
  layer: 'frontend',
  explicitLayer: true,
  archived: false,
  status: 'active',
  health: 'healthy',
  owners: [],
  ...patch,
})
const doc = (
  kind: WikiKind,
  id: string,
  editUrl: string,
  patch: Partial<WikiDocument>,
): WikiDocument => ({
  key: `${kind}:${id}`,
  id,
  kind,
  title: `${kind} ${id}`,
  body: '',
  status: 'active',
  tags: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  createdBy: null,
  updatedBy: null,
  associations: [],
  related: [],
  editUrl,
  ...patch,
})
export const about = (id: string, body = '') =>
  doc('asset', id, `/assets/${id}`, { body })
const on = (assetIds: string[]) =>
  assetIds.map((assetId) => ({ assetId, label: 'Direct' }))

export const item = (
  id: string,
  assetId: string,
  {
    type = 'bug',
    severity = 'medium',
    associations = [assetId],
    ...patch
  }: Partial<Omit<WikiDocument, 'associations'>> & {
    type?: WorkItemType
    severity?: WorkItemSeverity
    associations?: string[]
  } = {},
) =>
  doc('work-item', id, `/work-items/${id}`, {
    title: `Item ${id}`,
    status: 'open',
    assetId,
    work: { type, severity },
    associations: on(associations),
    ...patch,
  })
export const plan = (id: string, assetIds: string[], patch: Partial<WikiDocument> = {}) =>
  doc('plan', id, `/plans/${id}`, { associations: on(assetIds), ...patch })
export const spec = (id: string, assetIds: string[], patch: Partial<WikiDocument> = {}) =>
  doc('spec', id, `/specs/${id}`, { associations: on(assetIds), version: 1, ...patch })
export const capability = (id: string, assetId: string, patch: Partial<WikiDocument> = {}) =>
  doc('capability', id, `/assets/${assetId}`, {
    assetId,
    associations: on([assetId]),
    deliveries: [],
    ...patch,
  })
