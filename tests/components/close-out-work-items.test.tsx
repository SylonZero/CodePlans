import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CloseOutWorkItems, defaultCloseOutSelection } from '@/components/close-out-work-items'
import type { OpenLinkedWorkItem } from '@/lib/db/close-out'

const item = (id: string, over: Partial<OpenLinkedWorkItem> = {}): OpenLinkedWorkItem => ({
  id, title: `Item ${id}`, type: 'bug', status: 'open', severity: 'medium', mirrored: false, otherOpenPlans: [], unfinishedTaskCount: 0, ...over,
})

const items = [
  item('own'),
  item('shared', { status: 'in_progress', otherOpenPlans: [{ id: 'p2', title: 'Other plan', status: 'active' }] }),
  item('mirrored', { mirrored: true }),
  item('unfinished', { unfinishedTaskCount: 2 }),
]

describe('CloseOutWorkItems', () => {
  it('pre-selects only finished items nothing else is working on', () => {
    expect(defaultCloseOutSelection(items)).toEqual(['own'])
  })

  it('lists every open item with a checkbox, ticked per the selection, mirrored ones disabled', () => {
    const html = renderToStaticMarkup(
      <CloseOutWorkItems items={items} selected={['own']} onChange={() => {}} scope="plan" />,
    )
    expect(html).toContain('4 linked work items are still open')
    expect(html.match(/role="checkbox"/g)).toHaveLength(4)
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(html.match(/data-disabled=""/g)).toHaveLength(1)
    expect(html).toContain('Also on Other plan')
    expect(html).toContain('2 tasks not done')
    expect(html).toContain('Mirrored from a tracker')
    expect(html).toContain('when the plan is completed')
  })

  it('renders nothing when no linked item is open', () => {
    expect(renderToStaticMarkup(<CloseOutWorkItems items={[]} selected={[]} onChange={() => {}} scope="release" />)).toBe('')
  })
})
