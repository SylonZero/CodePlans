import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { choiceProblem, defaultRecordChoice, RecordChangesSection, toRecordChange, UnfinishedSpecs } from '@/components/record-changes'
import type { CaptureCapability, CaptureItem } from '@/lib/db/record-proposals'

const item = (over: Partial<CaptureItem> = {}): CaptureItem => ({
  id: 'i1', title: 'Parquet output', description: 'As asked', area: 'Export', assetId: 'a1', assetName: 'API', resolved: true, specs: [], ...over,
})
const caps: CaptureCapability[] = [
  { id: 'c1', title: 'Search', description: 'Finds', area: 'Search', revision: 1 },
  { id: 'c2', title: 'Bulk export', description: 'CSV', area: 'Export', revision: 4 },
]
const section = (i: CaptureItem, choice = defaultRecordChoice(i, caps)) =>
  renderToStaticMarkup(<RecordChangesSection items={[i]} capabilities={{ a1: caps }} choices={{ [i.id]: choice }} onChange={() => {}} />)

describe('record choices', () => {
  it('starts on "Decide later", which changes nothing', () => {
    const choice = defaultRecordChoice(item(), caps)
    expect(choice.kind).toBe('later')
    expect(choiceProblem(item(), choice)).toBeNull()
    expect(toRecordChange(item(), choice, caps)).toBeNull()
  })

  it("starts from an agent's proposal", () => {
    const proposed = item({ proposal: { id: 'p1', kind: 'improve', capabilityId: 'c2', summary: 'Adds Parquet', proposedByKind: 'agent' } })
    const choice = defaultRecordChoice(proposed, caps)
    expect(toRecordChange(proposed, choice, caps)).toEqual({ kind: 'improve', workItemIds: ['i1'], capabilityId: 'c2', summary: 'Adds Parquet' })
    expect(section(proposed)).toContain('Proposed by an agent')
  })

  it('shows and submits text a proposal rewrites, with the revision it was read at', () => {
    const proposed = item({ proposal: { id: 'p1', kind: 'improve', capabilityId: 'c2', description: 'CSV and Parquet' } })
    expect(section(proposed)).toContain('CSV and Parquet')
    expect(toRecordChange(proposed, defaultRecordChoice(proposed, caps), caps)).toMatchObject({ title: 'Bulk export', description: 'CSV and Parquet', capabilityRevision: 4 })
  })

  it('falls back to "Decide later" when the proposed core feature is gone', () => {
    const proposed = item({ proposal: { id: 'p1', kind: 'improve', capabilityId: 'gone' } })
    expect(defaultRecordChoice(proposed, caps).kind).toBe('later')
  })

  it('says what is missing', () => {
    const several = item({ specs: [{ id: 's1', title: 'A', version: 1 }, { id: 's2', title: 'B', version: 2 }] })
    const base = defaultRecordChoice(several, caps, 'add')
    expect(choiceProblem(several, base)).toContain('spec')
    expect(choiceProblem(several, { ...base, specId: 's2' })).toBeNull()
    expect(choiceProblem(item(), { ...base, kind: 'improve' })).toContain('core feature')
    expect(choiceProblem(item(), { ...base, title: ' ' })).toContain('title')
    expect(toRecordChange(several, { ...base, specId: 's2' }, caps)).toMatchObject({ kind: 'add', title: 'Parquet output', specId: 's2' })
  })
})

describe('RecordChangesSection', () => {
  it("lists core features in the item's area first", () => {
    const html = section(item(), { ...defaultRecordChoice(item(), caps), kind: 'improve' })
    expect(html.indexOf('>Bulk export<')).toBeLessThan(html.indexOf('>Search<'))
    expect(html).toContain('Choose the core feature it improves.')
  })

  it('asks for an asset, or sends a grouped proposal to the Record tab', () => {
    expect(section(item({ assetId: undefined, assetName: undefined }))).toContain('Set its asset')
    expect(section(item({ groupedProposal: true }))).toContain('/assets/a1?tab=record')
  })

  it('links unfinished specs', () => {
    expect(renderToStaticMarkup(<UnfinishedSpecs specs={[]} />)).toBe('')
    const html = renderToStaticMarkup(<UnfinishedSpecs specs={[{ id: 's1', title: 'Export spec', status: 'draft' }]} />)
    expect(html).toContain('href="/specs/s1"')
    expect(html).toContain('Draft')
  })
})
