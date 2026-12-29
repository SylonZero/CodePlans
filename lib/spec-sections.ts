import { diffLines, diffStats, type DiffLine } from '@/lib/text-diff'

/**
 * Markdown section parsing for specs, shared by the outline, section reads,
 * diff_spec and section-anchored comments.
 *
 * Headings are ATX (`## Heading`) outside fenced code blocks. Slugs follow
 * the GitHub heading convention: lowercase, punctuation dropped, spaces to
 * hyphens, and repeated headings numbered (`auth`, `auth-1`, ...). A slug
 * stays the same across versions as long as its heading text is unchanged.
 */
export type SpecSection = {
  slug: string
  /** Plain heading text, markdown punctuation kept only where it is part of the words. */
  heading: string
  level: number
  /** 0-based line index of the heading. */
  startLine: number
  /** Exclusive end of the heading's own block (up to the next heading of any level, or EOF). */
  endLine: number
  /** Exclusive end of the section's full text (up to the next heading of the same or a higher level, or EOF). */
  fullEndLine: number
  /** The heading line plus its own lines, without subsections. */
  ownText: string
  /** The heading plus everything through its subsections. */
  text: string
  /** Lines in `text`. */
  lineCount: number
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const ATX = /^\s{0,3}(#{1,6})[ \t]+(.*?)\r?$/
const CLOSING_HASHES = /[ \t]+#+[ \t]*$/

/** GitHub-style heading slug, numbered when the same heading repeats. */
export function headingSlug(heading: string, used: Set<string>): string {
  const plain = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim()
  const base = plain
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'section'
  let slug = base
  let n = 1
  while (used.has(slug)) slug = `${base}-${n++}`
  used.add(slug)
  return slug
}

export function parseSpecSections(body: string): SpecSection[] {
  const lines = body.split('\n')
  const headings: { line: number; level: number; heading: string }[] = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = line.match(FENCE)
    if (fence !== null) {
      // A closing fence is the same marker character, nothing else on the line.
      if (f && f[1][0] === fence && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null
      continue
    }
    if (f) { fence = f[1][0]; continue }
    const m = line.match(ATX)
    if (m) headings.push({ line: i, level: m[1].length, heading: m[2].replace(CLOSING_HASHES, '').trim() })
  }
  const used = new Set<string>()
  return headings.map((h, idx) => {
    const next = headings[idx + 1]
    const endLine = next ? next.line : lines.length
    const closes = headings.slice(idx + 1).find((n) => n.level <= h.level)
    const fullEndLine = closes ? closes.line : lines.length
    return {
      slug: headingSlug(h.heading, used),
      heading: h.heading,
      level: h.level,
      startLine: h.line,
      endLine,
      fullEndLine,
      ownText: lines.slice(h.line, endLine).join('\n'),
      text: lines.slice(h.line, fullEndLine).join('\n'),
      lineCount: fullEndLine - h.line,
    }
  })
}

export type SectionEdit = 'replace' | 'insert_after'

/**
 * Replace a section (its heading through its subsections) or add text right
 * after it. The text starts with its own heading, so a section can be renamed
 * but not silently merged into the one before it. Everything else in the body
 * stays exactly as it was. `line` is where the new text starts.
 */
export function editSection(body: string, section: SpecSection, text: string, mode: SectionEdit): { body: string; line: number } {
  const next = text.trim().split('\n')
  const heading = next[0].match(ATX)
  if (!heading) throw new Error('The text must start with its own heading, e.g. "## Rollout".')
  if (mode === 'replace' && heading[1].length !== section.level) {
    throw new Error(`"${section.heading}" is a level ${section.level} heading. Keep that level (${'#'.repeat(section.level)}) when replacing it.`)
  }
  const lines = body.split('\n')
  const before = lines.slice(0, mode === 'replace' ? section.startLine : section.fullEndLine)
  const after = lines.slice(section.fullEndLine)
  if (before.length && before[before.length - 1].trim()) before.push('')
  // A blank line before the next heading, or the final newline the body had.
  if (after.length || body.endsWith('\n')) next.push('')
  return { body: [...before, ...next, ...after].join('\n'), line: before.length }
}

/** Text before the first heading; empty when the body starts with a heading. */
export function preambleOf(body: string, sections: SpecSection[]): string {
  const lines = body.split('\n')
  return lines.slice(0, sections[0]?.startLine ?? lines.length).join('\n')
}

/** The pseudo-slug a changed preamble is reported under; can't collide with a heading slug. */
export const PREAMBLE_SLUG = '_preamble'

export type SectionChange = 'added' | 'removed' | 'changed' | 'unchanged'

export type DiffSection = {
  slug: string
  heading: string
  change: SectionChange
  linesAdded: number
  linesRemoved: number
}

export type DiffHunk = {
  slug: string
  heading: string
  /** Only added and removed lines; unchanged lines are left out to keep it speakable. */
  lines: DiffLine[]
}

export type SpecDiff = { sections: DiffSection[]; hunks: DiffHunk[]; truncated: boolean }

export const MAX_DIFF_HUNK_LINES = 200

const lineCount = (text: string) => text.split('\n').length

/**
 * Compare two spec bodies section by section. Each section is compared on its
 * own block (heading + direct lines, without subsections), so a change in a
 * subsection is reported once, against that subsection.
 */
export function diffSpecBodies(before: string, after: string, opts: { maxHunkLines?: number } = {}): SpecDiff {
  const beforeSections = parseSpecSections(before)
  const afterSections = parseSpecSections(after)
  const beforeBySlug = new Map(beforeSections.map((s) => [s.slug, s]))
  const afterBySlug = new Map(afterSections.map((s) => [s.slug, s]))

  const sections: DiffSection[] = []
  const changed: { slug: string; heading: string; before: string | null; after: string | null }[] = []

  // A changed preamble (text before the first heading) is reported as its own section.
  const beforePre = preambleOf(before, beforeSections)
  const afterPre = preambleOf(after, afterSections)
  if (beforePre !== afterPre && (beforePre.trim() || afterPre.trim())) {
    const change: SectionChange = !beforePre.trim() ? 'added' : !afterPre.trim() ? 'removed' : 'changed'
    const stats = change === 'changed' ? diffStats(diffLines(beforePre, afterPre)) : { added: 0, removed: 0 }
    sections.push({
      slug: PREAMBLE_SLUG,
      heading: '(preamble)',
      change,
      linesAdded: change === 'added' ? lineCount(afterPre) : stats.added,
      linesRemoved: change === 'removed' ? lineCount(beforePre) : stats.removed,
    })
    changed.push({
      slug: PREAMBLE_SLUG,
      heading: '(preamble)',
      before: beforePre.trim() ? beforePre : null,
      after: afterPre.trim() ? afterPre : null,
    })
  }

  for (const s of afterSections) {
    const prev = beforeBySlug.get(s.slug)
    if (!prev) {
      sections.push({ slug: s.slug, heading: s.heading, change: 'added', linesAdded: lineCount(s.ownText), linesRemoved: 0 })
      changed.push({ slug: s.slug, heading: s.heading, before: null, after: s.ownText })
    } else if (prev.ownText === s.ownText) {
      sections.push({ slug: s.slug, heading: s.heading, change: 'unchanged', linesAdded: 0, linesRemoved: 0 })
    } else {
      const stats = diffStats(diffLines(prev.ownText, s.ownText))
      sections.push({ slug: s.slug, heading: s.heading, change: 'changed', linesAdded: stats.added, linesRemoved: stats.removed })
      changed.push({ slug: s.slug, heading: s.heading, before: prev.ownText, after: s.ownText })
    }
  }
  for (const s of beforeSections) {
    if (afterBySlug.has(s.slug)) continue
    sections.push({ slug: s.slug, heading: s.heading, change: 'removed', linesAdded: 0, linesRemoved: lineCount(s.ownText) })
    changed.push({ slug: s.slug, heading: s.heading, before: s.ownText, after: null })
  }

  const cap = opts.maxHunkLines ?? MAX_DIFF_HUNK_LINES
  const hunks: DiffHunk[] = []
  let remaining = cap
  let truncated = false
  for (const c of changed) {
    const lines: DiffLine[] = c.before === null
      ? c.after!.split('\n').map((text) => ({ kind: 'add' as const, text }))
      : c.after === null
        ? c.before.split('\n').map((text) => ({ kind: 'del' as const, text }))
        : diffLines(c.before, c.after).filter((l) => l.kind !== 'same')
    if (lines.length === 0) continue
    const take = lines.slice(0, remaining)
    if (take.length < lines.length) truncated = true
    remaining -= take.length
    if (take.length > 0) hunks.push({ slug: c.slug, heading: c.heading, lines: take })
  }

  return { sections, hunks, truncated }
}

/** Prose-normalized text for matching a quote anchor against a section. */
function prose(text: string) {
  return text.replace(/[*_`#>|~[\]]/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * The section a comment anchor belongs to: its named slug when it has one,
 * otherwise the deepest section whose text contains the quoted prose.
 */
export function sectionSlugForAnchor(anchor: { quote?: string; section?: string }, sections: SpecSection[]): string | null {
  if (anchor.section !== undefined) {
    return sections.some((s) => s.slug === anchor.section) ? anchor.section : null
  }
  if (anchor.quote === undefined) return null
  const quote = prose(anchor.quote)
  if (!quote) return null
  let deepest: SpecSection | null = null
  for (const s of sections) {
    if (prose(s.text).includes(quote) && (!deepest || s.level > deepest.level)) deepest = s
  }
  return deepest?.slug ?? null
}
