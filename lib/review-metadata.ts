import { z } from 'zod'

/**
 * Review metadata carried on comments, decisions and design notes: the lens
 * that produced a critique and the pattern decision it raised. Metadata only —
 * lens files and pattern catalogs live in the client, never here.
 */

/** Which published rule file produced a critique or decision. */
export const lensInput = z.object({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  sourceUrl: z.string().trim().max(500).optional(),
  commit: z.string().trim().max(100).optional(),
})
export type ReviewLens = z.infer<typeof lensInput>

export const PATTERN_DECISIONS = ['adopted', 'rejected', 'considered'] as const

/**
 * A pattern decision raised during spec review, carried on a comment. The
 * comment's subject and version say which spec it was raised on.
 */
export const patternInput = z.object({
  patternId: z.string().trim().min(1).max(200),
  patternName: z.string().trim().min(1).max(200),
  sourceUrl: z.string().trim().max(500).optional(),
  decision: z.enum(PATTERN_DECISIONS),
  reason: z.string().trim().min(1).max(2000),
})
export type CommentPattern = z.infer<typeof patternInput>

/** A pattern decision filed on an asset's record as a design note. */
export const designNotePatternInput = patternInput.extend({
  specId: z.string().optional(),
  specVersion: z.number().int().positive().optional(),
})
export type DesignNotePattern = z.infer<typeof designNotePatternInput>
