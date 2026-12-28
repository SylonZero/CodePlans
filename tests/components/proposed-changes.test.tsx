import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@/app/(dashboard)/actions', () => ({ confirmStillTrueAction: vi.fn(), decideRecordProposalAction: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { ProposedChanges } from '@/app/(dashboard)/assets/[id]/record-proposals'
import type { RecordProposal } from '@/lib/db/record-proposals'

const proposal = (id: string, over: Partial<RecordProposal> = {}): RecordProposal => ({
  id, assetId: 'a1', assetName: 'API', kind: 'verify', status: 'pending', subject: id, capabilityChanged: false, workItems: [],
  capability: { id: `cap-${id}`, title: id, description: 'Text', status: 'active', revision: 1 },
  evidence: { commit: '1a2b3c4d5e6f7a8b', files: [`src/${id}.ts`] }, createdAt: '2026-12-01T00:00:00.000Z', ...over,
})
const render = (proposals: RecordProposal[], canEdit = true) => renderToStaticMarkup(<ProposedChanges proposals={proposals} canEdit={canEdit} />)

describe('ProposedChanges', () => {
  it('confirms checks that found nothing wrong together, with the evidence for each', () => {
    const html = render([proposal('Search'), proposal('Exports'), proposal('Alerts', { kind: 'update', description: 'New' })])
    expect(html).toContain('Proposed changes (3)')
    expect(html).toContain('2 core features match the code')
    expect(html).toContain('Search, Exports')
    expect(html).toContain('Confirm all 2')
    expect(html).toContain('src/Search.ts')
  })

  it('keeps one edited since apart, because its current text needs a look', () => {
    const html = render([proposal('Search'), proposal('Exports'), proposal('Alerts', { capabilityChanged: true })])
    expect(html).toContain('Confirm all 2')
    expect(html).toContain('changed after this was proposed')
  })

  it('shows a single check as an ordinary proposal', () => {
    expect(render([proposal('Search')])).not.toContain('Confirm all')
  })

  it('offers no decision to someone who cannot edit', () => {
    const html = render([proposal('Search'), proposal('Exports')], false)
    expect(html).toContain('2 core features match the code')
    expect(html).not.toContain('Confirm all')
    expect(html).not.toContain('Reject')
  })
})
