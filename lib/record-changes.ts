// The shape of a change to an asset's record, shared by the MCP tools, the
// app's dialogs and the data layer. No data-layer imports: client safe.
import { z } from 'zod'

/**
 * - add: the asset does something new
 * - improve: delivered work made an existing capability better
 * - update: the text no longer matches what the asset does
 * - remove: the asset stopped doing it
 * - verify: checked against the code, and it is still true
 * - no_change: the work item changed nothing about what the asset does
 */
export const RECORD_CHANGE_KINDS = ['add', 'improve', 'update', 'remove', 'verify', 'no_change'] as const
export type RecordChangeKind = (typeof RECORD_CHANGE_KINDS)[number]

export const RECORD_PROPOSAL_STATUSES = ['pending', 'accepted', 'rejected'] as const
export type RecordProposalStatus = (typeof RECORD_PROPOSAL_STATUSES)[number]

/** Why a change is right: what was read, and at which commit. */
export const recordEvidenceInput = z.object({
  files: z.array(z.string().trim().min(1).max(500)).max(50).optional().describe('Repository paths that show it'),
  commit: z.string().trim().min(1).max(100).optional().describe('The commit the code was read at'),
  note: z.string().trim().min(1).max(2000).optional().describe('One or two sentences on what the code shows'),
})
export type RecordEvidence = z.infer<typeof recordEvidenceInput>

/** Whether two commit references name the same commit. One of them may be shortened. */
export function sameCommit(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false
  const [short, long] = [a.toLowerCase(), b.toLowerCase()].sort((x, y) => x.length - y.length)
  return short === long || (short.length >= 7 && long.startsWith(short))
}

/** Text a reviewer can change before accepting. */
export const recordTextFields = {
  title: z.string().trim().min(1).max(500).optional().describe('What the asset does, not the ticket title'),
  description: z.string().max(20_000).optional().describe('Markdown. With improve or update, replaces the current description'),
  area: z.string().trim().max(500).optional(),
  summary: z.string().trim().min(1).max(500).optional().describe('One line: what this delivery added, or why the change is needed'),
  specId: z.string().optional().describe('The spec it delivered, when the item has several'),
  specVersion: z.number().int().positive().optional(),
}

export const recordChangeInput = z.object({
  kind: z.enum(RECORD_CHANGE_KINDS),
  workItemIds: z.array(z.string()).min(1).max(100).optional()
    .describe('The delivered features or enhancements behind it, oldest first. Required for improve and no_change'),
  capabilityId: z.string().optional().describe('Required for improve, update, remove and verify'),
  capabilityRevision: z.number().int().positive().optional().describe("The capability's revision when you read it, from get_asset_record"),
  assetId: z.string().optional().describe('Only for an add with no work items'),
  ...recordTextFields,
  evidence: recordEvidenceInput.optional(),
  correctsCheck: z.boolean().optional()
    .describe('With update or remove: the last check at this same commit got it wrong. Needs evidence with the commit, the files and a note on what the check missed. Not for rewording text that is true'),
})
export type RecordChange = z.infer<typeof recordChangeInput>

/** One line saying what a change does, for lists and history. */
export const RECORD_CHANGE_LABELS: Record<RecordChangeKind, string> = {
  add: 'New core feature',
  improve: 'Improves',
  update: 'Updates the description of',
  remove: 'Removes',
  verify: 'Still true',
  no_change: 'No change to the record',
}

const DECIDED: Record<RecordChangeKind, string> = {
  add: 'Added to the record:', improve: 'Improved:', update: 'Updated:', remove: 'Removed from the record:',
  verify: 'Checked against the code:', no_change: 'Nothing to record for:',
}

/** How a decision reads in the asset's history, before the title it is about. */
export function recordDecisionLabel(kind: RecordChangeKind, status: 'accepted' | 'rejected') {
  return status === 'accepted' ? DECIDED[kind] : `Rejected a proposal (${RECORD_CHANGE_LABELS[kind].toLowerCase()}):`
}
