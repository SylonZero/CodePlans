import { and, desc, eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { reviewDecisions, reviews } from '@/lib/db/schema'
import { getSpec, getSpecRevision, updateSpec } from './specs'
import type { ApiKeyRef } from './attribution'
import { listComments, type CommentThread } from './comments'
import { diffSpecBodies, editSection, parseSpecSections, sectionSlugForAnchor, type SectionEdit, type SpecSection, type DiffHunk, type DiffSection } from '@/lib/spec-sections'

/** The last version this person approved, else the last version they decided on. */
export async function lastDecidedVersion(specId: string, userId: string): Promise<{ version: number; decision: string } | null> {
  const rows = await db.select({ version: reviewDecisions.version, decision: reviewDecisions.decision })
    .from(reviewDecisions)
    .innerJoin(reviews, eq(reviewDecisions.reviewId, reviews.id))
    .where(and(eq(reviews.subjectType, 'spec'), eq(reviews.subjectId, specId), eq(reviewDecisions.userId, userId)))
    .orderBy(desc(reviewDecisions.createdAt))
  const approved = rows.find((r) => r.decision === 'approved' && r.version !== null)
  const decided = approved ?? rows.find((r) => r.version !== null)
  return decided && decided.version !== null ? { version: decided.version, decision: decided.decision } : null
}

/** A spec's body at a version: the live row for the current version, retained history otherwise. */
async function bodyAt(specId: string, userId: string, version: number, current: { version: number; body: string }): Promise<string> {
  if (version === current.version) return current.body
  const revision = await getSpecRevision(specId, version, userId)
  if (!revision) throw new Error(`Version ${version} of this spec was not retained`)
  return revision.body
}

export type DiffSpecResult = {
  specId: string
  title: string
  fromVersion: number
  toVersion: number
  currentVersion: number
  sections: DiffSection[]
  hunks: DiffHunk[]
  truncated: boolean
}

/**
 * What changed in a spec between two versions. `toVersion` defaults to the
 * current version; `fromVersion` defaults to the last version the key owner
 * approved, else the last version they decided on.
 */
export async function diffSpec(specId: string, userId: string, opts: { fromVersion?: number; toVersion?: number } = {}): Promise<DiffSpecResult> {
  const spec = await getSpec(specId, userId)
  const toVersion = opts.toVersion ?? spec.version
  let fromVersion = opts.fromVersion
  if (fromVersion === undefined) {
    const last = await lastDecidedVersion(specId, userId)
    if (!last) throw new Error('You have not decided on this spec yet: pass fromVersion to compare from.')
    fromVersion = last.version
  }
  const before = await bodyAt(specId, userId, fromVersion, spec)
  const after = await bodyAt(specId, userId, toVersion, spec)
  const diff = diffSpecBodies(before, after)
  return { specId, title: spec.title, fromVersion, toVersion, currentVersion: spec.version, ...diff }
}

export type OutlineSection = {
  slug: string
  heading: string
  level: number
  lineCount: number
  openComments: number
}

/** Headings with level, stable slug, line count and open-comment count per section. */
export async function getSpecOutline(specId: string, userId: string, version?: number): Promise<{ specId: string; title: string; version: number; currentVersion: number; sections: OutlineSection[] }> {
  const spec = await getSpec(specId, userId)
  const v = version ?? spec.version
  const body = await bodyAt(specId, userId, v, spec)
  const sections = parseSpecSections(body)
  const threads = await listComments('spec', specId, userId)
  const counts = new Map<string, number>()
  for (const t of openThreads(threads)) {
    const slug = sectionSlugForAnchor(t.anchor ?? {}, sections)
    if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1)
  }
  return {
    specId, title: spec.title, version: v, currentVersion: spec.version,
    sections: sections.map((s) => ({
      slug: s.slug, heading: s.heading, level: s.level, lineCount: s.lineCount, openComments: counts.get(s.slug) ?? 0,
    })),
  }
}

export type SectionRead = {
  specId: string
  title: string
  version: number
  currentVersion: number
  slug: string
  heading: string
  level: number
  text: string
  comments: CommentThread[]
}

function requireSection(sections: SpecSection[], slug: string, version: number) {
  const section = sections.find((s) => s.slug === slug)
  if (section) return section
  const known = sections.length ? ` Sections: ${sections.map((s) => s.slug).join(', ')}` : ' This spec has no headings.'
  throw new Error(`No section "${slug}" in version ${version}.${known}`)
}

export type SectionEditResult = { specId: string; title: string; status: string; version: number; previousVersion: number; slug: string; heading: string }

/**
 * Change one section of a spec's current version, as an agent. The version
 * that was read is required: slugs and text are only right for that version.
 */
export async function updateSpecSection(
  specId: string, userId: string,
  edit: { slug: string; text: string; mode: SectionEdit; expectedVersion: number; changeSummary?: string }, key?: ApiKeyRef,
): Promise<SectionEditResult> {
  const spec = await getSpec(specId, userId)
  if (spec.version !== edit.expectedVersion) throw new Error(`This spec is now at version ${spec.version}. Read the section again before changing it.`)
  const { body, line } = editSection(spec.body, requireSection(parseSpecSections(spec.body), edit.slug, spec.version), edit.text, edit.mode)
  const updated = await updateSpec(specId, { body, expectedVersion: edit.expectedVersion, changeSummary: edit.changeSummary }, userId, 'agent', key)
  const written = parseSpecSections(body).find((s) => s.startLine === line)!
  return {
    specId, title: updated.title, status: updated.status, version: updated.version, previousVersion: spec.version,
    slug: written.slug, heading: written.heading,
  }
}

/** One section's text, through its subsections, plus the open comment threads anchored to it. */
export async function getSpecSection(specId: string, userId: string, slug: string, version?: number): Promise<SectionRead> {
  const spec = await getSpec(specId, userId)
  const v = version ?? spec.version
  const body = await bodyAt(specId, userId, v, spec)
  const sections = parseSpecSections(body)
  const section = requireSection(sections, slug, v)
  const threads = await listComments('spec', specId, userId)
  const comments = openThreads(threads).filter((t) => sectionSlugForAnchor(t.anchor ?? {}, sections) === slug)
  return {
    specId, title: spec.title, version: v, currentVersion: spec.version,
    slug: section.slug, heading: section.heading, level: section.level, text: section.text, comments,
  }
}

function openThreads(threads: CommentThread[]): CommentThread[] {
  return threads.filter((t) => !t.resolvedAt && !t.deleted)
}
