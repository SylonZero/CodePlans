import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@/app/(dashboard)/actions', () => ({ updateProductDescriptionAction: vi.fn() }))

import { DescriptionTab } from '@/app/(dashboard)/products/[slug]/description-tab'
import { Tabs } from '@/components/ui/tabs'

const render = (description: string, canEdit: boolean) =>
  renderToStaticMarkup(
    <Tabs defaultValue="description">
      <DescriptionTab productId="p1" productSlug="p-one" description={description} canEdit={canEdit} />
    </Tabs>,
  )

describe('DescriptionTab', () => {
  it('renders the description as markdown, not source', () => {
    const html = render('## Overview\n\nA **bold** claim.\n\n- one\n- two', true)
    expect(html).toContain('<h2>Overview</h2>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<li>one</li>')
    expect(html).not.toContain('## Overview')
  })

  it('offers Edit only to someone who can save', () => {
    expect(render('Text', true)).toContain('Edit</button>')
    expect(render('Text', false)).not.toContain('Edit</button>')
  })

  it('shows an empty state for a blank description', () => {
    expect(render('  ', true)).toContain('No description yet.')
  })
})
