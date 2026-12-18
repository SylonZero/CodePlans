import { describe, expect, it } from 'vitest'
import {
  PREAMBLE_SLUG, diffSpecBodies, headingSlug, parseSpecSections, preambleOf, sectionSlugForAnchor,
} from '@/lib/spec-sections'

const BODY = `# Title
Intro line.

## Context
Why we need it.

### Constraints
No downtime.

## Goals
- One
- Two

\`\`\`md
## Not a heading
\`\`\`

## Rollout
Ship it.`

describe('heading slugs', () => {
  it('follows the GitHub convention', () => {
    expect(headingSlug('What changed?', new Set())).toBe('what-changed')
    expect(headingSlug('1. Context', new Set())).toBe('1-context')
    expect(headingSlug('**Bold** `code` [link](https://x.test)', new Set())).toBe('bold-code-link')
  })

  it('numbers repeated headings', () => {
    const used = new Set<string>()
    expect(headingSlug('Auth', used)).toBe('auth')
    expect(headingSlug('Auth', used)).toBe('auth-1')
    expect(headingSlug('Auth', used)).toBe('auth-2')
  })
})

describe('parseSpecSections', () => {
  const sections = parseSpecSections(BODY)

  it('finds ATX headings and ignores fenced code blocks', () => {
    expect(sections.map((s) => s.slug)).toEqual(['title', 'context', 'constraints', 'goals', 'rollout'])
    expect(sections.map((s) => s.level)).toEqual([1, 2, 3, 2, 2])
    expect(sections.find((s) => s.slug === 'goals')!.ownText).toContain('## Not a heading')
  })

  it('reads a section through its subsections, ending at the next heading of the same or a higher level', () => {
    const context = sections.find((s) => s.slug === 'context')!
    expect(context.text).toContain('### Constraints')
    expect(context.text).toContain('No downtime.')
    expect(context.text).not.toContain('## Goals')
    expect(context.lineCount).toBe(context.text.split('\n').length)
    // Its own block stops at the subsection.
    expect(context.ownText).not.toContain('### Constraints')
  })

  it('stops a subsection at the next heading of the same or a higher level', () => {
    const constraints = sections.find((s) => s.slug === 'constraints')!
    expect(constraints.text).toContain('No downtime.')
    expect(constraints.text).not.toContain('## Goals')
  })

  it('keeps slugs stable across versions while heading text is unchanged', () => {
    const later = parseSpecSections(BODY.replace('Ship it.', 'Ship it safely.'))
    expect(later.map((s) => s.slug)).toEqual(['title', 'context', 'constraints', 'goals', 'rollout'])
    // A renamed heading gets a new slug, so a diff reports it as removed + added.
    const renamed = parseSpecSections(BODY.replace('## Goals', '## New Goals'))
    expect(renamed.map((s) => s.slug)).toEqual(['title', 'context', 'constraints', 'new-goals', 'rollout'])
  })

  it('takes the preamble as the text before the first heading', () => {
    const withPreamble = 'Draft note.\n\n# Title\nBody.'
    expect(preambleOf(withPreamble, parseSpecSections(withPreamble)).trim()).toBe('Draft note.')
    expect(preambleOf(BODY, sections)).toBe('')
  })
})

describe('sectionSlugForAnchor', () => {
  const sections = parseSpecSections(BODY)

  it('uses a named section slug when the anchor has one', () => {
    expect(sectionSlugForAnchor({ section: 'goals' }, sections)).toBe('goals')
    expect(sectionSlugForAnchor({ section: 'missing' }, sections)).toBeNull()
  })

  it('maps a quote to the deepest section whose text contains it', () => {
    expect(sectionSlugForAnchor({ quote: 'No downtime.' }, sections)).toBe('constraints')
    expect(sectionSlugForAnchor({ quote: 'Why we need it.' }, sections)).toBe('context')
    expect(sectionSlugForAnchor({ quote: 'not there' }, sections)).toBeNull()
  })
})

describe('diffSpecBodies', () => {
  const before = `# Spec
Intro

## Auth
Old auth text.

## Old section
Gone.

### Detail
Old detail.`
  const after = `# Spec
Intro

## Auth
New auth text.
Extra line.

### Detail
New detail.

## Rollout
Ship it.`

  it('summarises sections by heading with line counts', () => {
    const { sections } = diffSpecBodies(before, after)
    const bySlug = Object.fromEntries(sections.map((s) => [s.slug, s]))
    expect(bySlug.spec).toMatchObject({ change: 'unchanged', linesAdded: 0, linesRemoved: 0 })
    expect(bySlug.auth).toMatchObject({ change: 'changed', linesAdded: 2, linesRemoved: 1 })
    expect(bySlug.detail).toMatchObject({ change: 'changed', linesAdded: 2, linesRemoved: 1 })
    expect(bySlug.rollout).toMatchObject({ change: 'added', linesAdded: 2, linesRemoved: 0 })
    expect(bySlug['old-section']).toMatchObject({ change: 'removed', linesAdded: 0, linesRemoved: 3 })
    // A change in a subsection is reported once, against the subsection.
    expect(sections.map((s) => s.slug)).toEqual(['spec', 'auth', 'detail', 'rollout', 'old-section'])
  })

  it('returns added and removed lines per changed section, without unchanged lines', () => {
    const { hunks, truncated } = diffSpecBodies(before, after)
    expect(truncated).toBe(false)
    const auth = hunks.find((h) => h.slug === 'auth')!
    expect(auth.lines).toEqual([
      { kind: 'del', text: 'Old auth text.' },
      { kind: 'add', text: 'New auth text.' },
      { kind: 'add', text: 'Extra line.' },
    ])
    for (const h of hunks) for (const l of h.lines) expect(l.kind).not.toBe('same')
    expect(hunks.map((h) => h.slug)).toEqual(['auth', 'detail', 'rollout', 'old-section'])
  })

  it('caps the hunks and flags truncation', () => {
    const { hunks, truncated } = diffSpecBodies(before, after, { maxHunkLines: 4 })
    expect(truncated).toBe(true)
    expect(hunks.reduce((n, h) => n + h.lines.length, 0)).toBe(4)
  })

  it('reports a changed preamble under its own slug', () => {
    const { sections, hunks } = diffSpecBodies('Old intro.\n# Title\nBody', 'New intro.\n# Title\nBody')
    const preamble = sections.find((s) => s.slug === PREAMBLE_SLUG)!
    expect(preamble).toMatchObject({ change: 'changed', heading: '(preamble)', linesAdded: 1, linesRemoved: 1 })
    expect(hunks[0]).toMatchObject({ slug: PREAMBLE_SLUG })
  })

  it('finds nothing changed between a body and itself', () => {
    const { sections, hunks, truncated } = diffSpecBodies(BODY, BODY)
    expect(sections.every((s) => s.change === 'unchanged')).toBe(true)
    expect(hunks).toEqual([])
    expect(truncated).toBe(false)
  })
})
