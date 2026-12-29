import { and, eq } from 'drizzle-orm'
import type { ZodRawShape } from 'zod'
import { designNotePatternInput, lensInput, patternInput } from '@/lib/review-metadata'
import { VOICE_TOOLS, type Toolset } from '@/lib/mcp/toolsets'
import { isAuthorKey, isReviewKey, refuseAuthorMode, refuseForAuthorScope, refuseForReviewScope, type ToolExtra } from '@/lib/mcp/tool-scopes'
import { createSpec, updateSpec, supersedeSpec, linkSpec, unlinkSpec, getSpec, listSpecsWithReview, listSpecRevisions, getSpecRevision, specInput, specUpdateInput, specUpdateFields, specTargetType, specRelationshipType, SPEC_STATUSES, SUBJECT_REVIEW_STATES, DELIVERY_STATES } from '@/lib/db/specs'
import type { ArtifactActor } from '@/lib/db/attribution'
import { REVIEW_SECTIONS } from '@/lib/review-rank'
import { z } from 'zod'
import type { DeclineReason, TriageState } from '@/lib/db/schema.sqlite'
import {
  canDeleteCodePlan, canDeleteRelease, canDeleteWorkItem, canDeleteTask, canDeleteAsset, canDeleteProduct,
  assertCanWrite, canCreateProductIn, VIEW_ONLY_MESSAGE, type WriteTarget,
} from '@/lib/db/authz'
import {
  getProducts,
  getProduct,
  getProductDependencyEdges,
  getWorkItem,
  getWorkItems,
  getTasks,
  getCodePlans,
  getCodePlan,
  getImpactedAssets,
  getReleases,
  getRelease,
  getAssetHistory,
  getAssetRecord,
  type TaskWithContext,
} from '@/lib/db/queries'
import {
  createProduct,
  updateProduct,
  archiveProduct,
  restoreProduct,
  createAsset,
  updateAsset,
  archiveAsset,
  restoreAsset,
  setAssetOwners,
  createAssetDependency,
  deleteAssetDependency,
  createWorkItem,
  updateWorkItem,
  updateWorkItemStatus,
  deleteWorkItem,
  linkWorkItemToPlan,
  unlinkWorkItemFromPlan,
  createCodePlan,
  updateCodePlan,
  deleteCodePlan,
  createTask,
  planWorkItem,
  moveTask,
  reorderTasks,
  updateTask,
  updateTaskStatus,
  deleteTask,
  updatePlanAsset,
  addPlanAsset,
  removePlanAsset,
  createRelease,
  updateRelease,
  deleteRelease,
  attachPlanToRelease,
  detachPlanFromRelease,
  setReleaseAsset,
  removeReleaseAsset,
  createDesignNote,
  moveAsset,
} from '@/lib/db/mutations'
import { getAssetOptions, getAssetDetail } from '@/lib/db/queries'
import { completePlan, shipRelease, type CloseOutResult, type RecordCloseOut } from '@/lib/db/close-out'
import {
  assetsOfProposals, decideRecordProposals, listRecordProposals, proposeRecordChanges, type RecordChangeResult,
} from '@/lib/db/record-proposals'
import { RECORD_PROPOSAL_STATUSES, recordChangeInput, recordTextFields } from '@/lib/record-changes'
import { search, SEARCH_TYPES } from '@/lib/db/search'
import { taskOwner } from '@/lib/db/plan-tasks'
import { unplannedWorkItems } from '@/lib/task-groups'
import { getCaller, resolveAssigneeEmail } from '@/lib/mcp/users'
import { getProductRecord } from '@/lib/db/product-record'
import { getProductAudience } from '@/lib/db/comments'
import { OPEN_WORK_ITEM_STATUSES } from '@/lib/work-item-buckets'
import { paginate, compactPlan, compactRecord, compactWorkItem, compactSpec, DEFAULT_LIMIT, MAX_LIMIT } from '@/lib/mcp/list-shape'
import { TRIAGE_STATES, DECLINE_REASONS, IntakeError, importExternalWorkItems, triageWorkItem } from '@/lib/db/intake'

const triageStateSchema = z.enum(TRIAGE_STATES as [TriageState, ...TriageState[]])
const declineReasonSchema = z.enum(DECLINE_REASONS as [DeclineReason, ...DeclineReason[]])
const externalRefSchema = {
  externalKey: z.string().optional().describe('Where an outside report lives, unique per product, e.g. "owner/repo#123" or "forum:thread-88". Makes the item external and untriaged.'),
  externalUrl: z.string().url().optional(),
  externalState: z.string().optional().describe('Upstream state as the source reports it, e.g. "open" or "closed"'),
}

const resolveLinkedSchema = z.union([z.boolean(), z.array(z.string())]).optional().describe(
  'Resolve linked work items that are still open, planned or in progress. true resolves every one that is safe to: not mirrored from a tracker, and not also linked to another draft or active plan. An array of work item ids resolves exactly those (use it to leave follow-ups open, or to resolve an item another plan still links). Omit to resolve nothing.',
)

const recordChangesSchema = {
  recordChanges: z.array(recordChangeInput).min(1).max(50).optional().describe(
    'What the delivered work changed in the asset record. Per resolved feature or enhancement: improve an existing capability (preferred when one covers it), add a new one, or no_change. Read get_asset_record first.',
  ),
  acceptRecordChanges: z.boolean().optional().describe(
    'true only when the person has seen these exact recordChanges and said yes; they are then written to the record. Otherwise leave it out: they are filed as proposals for a person to decide.',
  ),
  channel: z.string().max(40).optional().describe('How the person gave that yes: voice, chat, cli or ide.'),
}

const DECIDE_HINT = 'Waiting for a person on the asset\'s Record tab. Show them, and call decide_record_proposals only with what they say.'

/** Why something an agent sent didn't change anything. */
function recordHint(results: RecordChangeResult[]) {
  return results.some((r) => r.outcome === 'filed' || r.outcome === 'already_pending') ? { proposalsHint: DECIDE_HINT } : {}
}

/** The close-out part of a complete_plan / ship_release result. */
function closeOutResult(c: CloseOutResult & RecordCloseOut) {
  return {
    resolvedWorkItems: c.resolvedWorkItems,
    ...(c.skippedWorkItems.length > 0 ? { skippedWorkItems: c.skippedWorkItems } : {}),
    openLinkedWorkItems: c.openLinkedWorkItems,
    ...(c.openLinkedWorkItems.length > 0
      ? { closeOutHint: 'These linked work items are still open. Resolve the ones this delivered (resolveLinkedWorkItems, or update_work_item_status) and leave real follow-ups open.' }
      : {}),
    ...(c.recordChanges ? { recordChanges: c.recordChanges, ...recordHint(c.recordChanges) } : {}),
    unrecordedWorkItems: c.unrecordedWorkItems,
    ...(c.unrecordedWorkItems.some((i) => !i.pendingProposalId)
      ? { unrecordedHint: 'Nobody has said what these delivered items changed in the asset record. Draft it with propose_record_changes (improve, add or no_change), or ask the person.' }
      : {}),
  }
}

/** A work item's task without what the item around it already says. */
function taskRow({ workItemId: _item, workItemTitle: _title, codePlanId: _plan, planId: _planId, planTitle: _planTitle, planStatus: _planStatus, ...task }: TaskWithContext) {
  return task
}

/** Said when work on an item is set up or started before it has any tasks. */
async function planningHint(workItemId: string, userId: string): Promise<{ planningHint?: string }> {
  const item = await getWorkItem(workItemId, userId)
  if (!item || item.taskCount > 0 || ['resolved', 'wont_do'].includes(item.status)) return {}
  return { planningHint: `"${item.title}" has no tasks yet. Before working on it, break it into the technical steps to build it, at least one: plan_work_item, workItemId ${item.id}.` }
}

/** Guard: the key's user must be able to see the product. */
async function assertProductAccess(userId: string, productId: string) {
  const visible = await getProducts(userId, productId)
  if (visible.length === 0) throw new Error('Product not found or not accessible')
}

function uid(extra: ToolExtra): string {
  const userId = extra.authInfo?.extra?.userId
  if (typeof userId !== 'string') throw new Error('Unauthorized')
  return userId
}

/**
 * The key's owner acting through an agent, with the key that carried the
 * call so the review path can record it. Never a client-supplied user.
 */
function agent(extra: ToolExtra): ArtifactActor {
  const e = extra.authInfo?.extra ?? {}
  const key = typeof e.keyId === 'string' ? { id: e.keyId, name: String(e.keyName ?? ''), prefix: String(e.keyPrefix ?? '') } : undefined
  return { id: uid(extra), kind: 'agent', ...(key ? { key } : {}) }
}

function canWriteKey(extra: ToolExtra) {
  return !!extra.authInfo?.scopes?.includes('write')
}

/**
 * Write scope, or the author scope on a tool an author may use. Author keys
 * were already refused at registration for tools outside their reach, and
 * modes they can't use are refused inside the tool (refuseAuthorMode).
 */
function requireWrite(extra: ToolExtra) {
  if (!canWriteKey(extra) && !isAuthorKey(extra)) {
    throw new Error('This API key is read-only — a key with write scope is required.')
  }
}

/** The key kind that gets the bounded comment rules, for its error messages. */
function boundedCommenter(extra: ToolExtra): string | null {
  return isReviewKey(extra) ? 'Review keys' : isAuthorKey(extra) ? 'Author keys' : null
}

/**
 * Work-item statuses an author key may not set: dismissing an item is the
 * team's call. Resolving an item the author's own work closed out is allowed.
 */
const AUTHOR_REFUSED_WORK_ITEM_STATUSES = new Set(['wont_do'])


/** True when the key may record the owner's decisions: write scope, or the review scope. */
function canDecideKey(extra: ToolExtra) {
  return canWriteKey(extra) || isReviewKey(extra)
}

/**
 * Write scope, or the review or author scope on a tool that key may use. Read
 * keys are refused here with the usual message; review and author keys were
 * already refused at registration for tools outside their reach.
 */
function requireActingKey(extra: ToolExtra) {
  if (!canWriteKey(extra) && !isReviewKey(extra) && !isAuthorKey(extra)) {
    throw new Error('This API key is read-only — a key with write or review scope is required.')
  }
}

/** Write scope on the key, plus editor-or-above on every target's product. */
async function requireWriteTo(extra: ToolExtra, ...targets: WriteTarget[]) {
  requireWrite(extra)
  await assertCanWrite(uid(extra), ...targets)
}

/** Run an intake operation, returning rule violations as { error } rather than throwing. */
async function intake(fn: () => Promise<unknown>) {
  try {
    return json(await fn())
  } catch (err) {
    if (err instanceof IntakeError) return json({ error: err.message })
    throw err
  }
}

/** Compact JSON: no indentation, so responses spend fewer tokens. */
function json(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] }
}


/**
 * Register every CodePlans tool on `server`, filtered by toolset. Returns the
 * names actually registered (a smaller set on `voice`), so tests can assert
 * the scope table covers them all.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RegisterToolServer = { tool: (name: string, description: string, paramsSchema: ZodRawShape, cb: (args: any, extra: any) => Promise<any>) => unknown }
export function registerTools(server: RegisterToolServer, toolset: Toolset = 'full'): string[] {
  const names: string[] = []
  // Wrapped registration: skips tools outside the toolset, records the name,
  // and refuses a review- or author-scoped key on a tool outside its reach
  // before the handler runs. The schema stays generic so handler args keep
  // their types.
  const tool = <S extends ZodRawShape>(name: string, description: string, paramsSchema: S, cb: (args: z.output<z.ZodObject<S>>, extra: ToolExtra) => Promise<unknown>) => {
    if (toolset === 'voice' && !VOICE_TOOLS.includes(name)) return
    names.push(name)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    server.tool(name, description, paramsSchema, async (args: any, extra: ToolExtra) => {
      refuseForReviewScope(name, extra)
      refuseForAuthorScope(name, extra)
      return cb(args, extra)
    })
  }

    tool('create_spec', 'Create a native, product-owned GFM spec at version 1. Native specs start as draft. Git is an import source: supply sourceType git_import with sourceUrl, and the spec starts in_review so a person checks its content and classification before activating it or requesting a review.', specInput.shape,
      async (data, extra) => { requireWrite(extra); return json(await createSpec(data, uid(extra), 'agent')) })
    tool('update_spec', 'Update a spec. Changing title or body creates a new version (its text is kept in history, and approvals of the old text go stale). Changing only status, specType or area saves in place without a new version, so activating an approved spec keeps its approval. Use expectedVersion to reject stale edits. Superseded specs are read-only; use supersede_spec for a changed approach.', {
      id: z.string(), ...specUpdateFields,
    }, async ({ id, ...data }, extra) => {
      requireWrite(extra)
      if (data.status === 'active') refuseAuthorMode('update_spec', extra, 'activate a spec')
      if (data.status === 'archived') refuseAuthorMode('update_spec', extra, 'archive a spec')
      return json(await updateSpec(id, specUpdateInput.parse(data), uid(extra), 'agent', agent(extra).key))
    })
    tool('update_spec_section', 'Change one section of a spec without sending the whole body. Read it with get_spec_section, then send its full new text through its subsections, starting with its heading. mode insert_after leaves that section alone and adds the text after it, as a new section. expectedVersion is the version you read; the edit is refused if the spec has moved on. Creates a new version like update_spec, so approvals of the old text go stale. Returns the new version and the slug, not the body.', {
      id: z.string(), slug: z.string().describe('From get_spec_outline'), text: z.string().min(1).max(500_000).describe('Markdown, starting with the heading'),
      mode: z.enum(['replace', 'insert_after']).default('replace'),
      expectedVersion: z.number().int().positive(), changeSummary: z.string().trim().max(500).optional(),
    }, async ({ id, ...edit }, extra) => {
      requireWrite(extra)
      const { updateSpecSection } = await import('@/lib/db/spec-diff')
      return json(await updateSpecSection(id, uid(extra), edit, agent(extra).key))
    })
    tool('supersede_spec', 'Replace an approach: create a new draft at v1, preserve provenance and associations, and mark the old spec superseded. Delivery receipts stay on the old spec.', {
      oldId: z.string(), newBody: z.string().max(500_000), title: z.string().optional(),
    }, async ({ oldId, newBody, title }, extra) => { requireWrite(extra); return json(await supersedeSpec(oldId, newBody, title, uid(extra), 'agent')) })
    tool('link_spec', 'Associate a spec with an asset, work item, or plan in the same product. Plans use creates/revises/references (default references). Other targets have no relationshipType.', {
      specId: z.string(), targetType: specTargetType, targetId: z.string(), relationshipType: specRelationshipType.optional(),
    }, async ({ specId, targetType, targetId, relationshipType }, extra) => { requireWrite(extra); return json(await linkSpec(specId, targetType, targetId, relationshipType, uid(extra))) })
    tool('unlink_spec', 'Remove a spec association; historical events and delivery receipts remain.', { specLinkId: z.string() },
      async ({ specLinkId }, extra) => { requireWrite(extra); return json(await unlinkSpec(specLinkId, uid(extra))) })
    tool('get_spec', 'Read a spec body, current version, provenance, supersession pointers, and all associations.', { id: z.string() },
      async ({ id }, extra) => json(await getSpec(id, uid(extra))))
    tool('list_spec_revisions', 'List every retained version of a spec, newest first: version, status, change summary, author and time. Versions created before history was retained are absent.', { id: z.string() },
      async ({ id }, extra) => json((await listSpecRevisions(id, uid(extra))).map(({ body: _body, ...meta }) => meta)))
    tool('get_spec_revision', 'Read a spec exactly as it was at a pinned version (for example the sourceSpecVersion on a capability). Returns an error when that version predates retained history.', {
      id: z.string(), version: z.number().int().positive(),
    }, async ({ id, version }, extra) => json((await getSpecRevision(id, version, uid(extra))) ?? { error: `Version ${version} of this spec was not retained` }))
    tool('get_spec_outline', "A spec's section outline: each heading with its level, a stable slug, its line count and open-comment count. Walk a spec section by section with it, reading each with get_spec_section. Optionally pin a retained version.", {
      id: z.string(), version: z.number().int().positive().optional(),
    }, async ({ id, version }, extra) => {
      const { getSpecOutline } = await import('@/lib/db/spec-diff')
      return json(await getSpecOutline(id, uid(extra), version))
    })
    tool('get_spec_section', "One section of a spec, by slug from get_spec_outline: its text through its subsections (ending at the next heading of the same or a higher level) and the open comment threads anchored to it. Optionally pin a retained version.", {
      id: z.string(), slug: z.string(), version: z.number().int().positive().optional(),
    }, async ({ id, slug, version }, extra) => {
      const { getSpecSection } = await import('@/lib/db/spec-diff')
      return json(await getSpecSection(id, uid(extra), slug, version))
    })
    tool('diff_spec', "What changed in a spec between two versions: a section summary first (sections added, removed, changed or unchanged by heading, with line counts), then the added and removed lines per changed section, capped. toVersion defaults to the current version; fromVersion defaults to the last version this key owner approved, else the last version they decided on. Answers 'what changed since I approved this?' in one call.", {
      id: z.string(), fromVersion: z.number().int().positive().optional(), toVersion: z.number().int().positive().optional(),
    }, async ({ id, fromVersion, toVersion }, extra) => {
      const { diffSpec } = await import('@/lib/db/spec-diff')
      return json(await diffSpec(id, uid(extra), { fromVersion, toVersion }))
    })
    // ── My Work & notifications ────────────────────────────────────────────
    tool('whoami', "The person this API key belongs to: id, email, name, and the key's scope (read, review, author or write). Pass that email as ownerEmail, ownerEmails or assigneeEmail when work should be owned by or assigned to \"me\". For other people, see assignable in list_product_people.", {},
      async (_args, extra) => json({ ...(await getCaller(uid(extra))), scope: canWriteKey(extra) ? 'write' : isAuthorKey(extra) ? 'author' : isReviewKey(extra) ? 'review' : 'read' }))
    tool('get_my_work', "What's waiting on the key owner, in the same bands as the My Work page: needsYou (each item has a verb, a reason it is theirs, a url and a speakable headline; review items also carry the review queue's section and rank, so get_my_work and get_review_queue agree), inFlight (tasks grouped by plan with the plan's specs, approval state and PR status; plans they own; specs they're writing) and watching. Start a session here. Optionally scope to one product; lens panels for their responsibilities are included. With `since` (an ISO timestamp, e.g. the checkedAt returned last session), rows in needsYou and watching are marked isNew or isChanged relative to it; every response carries checkedAt to pass back next time.", {
      productId: z.string().optional(),
      since: z.string().optional().describe('ISO timestamp: mark rows new or changed since it.'),
    }, async ({ productId, since }, extra) => {
      const { getMyWork } = await import('@/lib/db/my-work')
      return json(await getMyWork(uid(extra), { productId, since }))
    })
    tool('list_notifications', "The key owner's notifications, newest first (not done, not snoozed), with the reason each was sent. With `since` (an ISO timestamp), only notifications created after it. Returns { notifications, checkedAt }; pass checkedAt back as since next session.", {
      limit: z.number().int().min(1).max(100).default(30),
      since: z.string().optional().describe('ISO timestamp: only notifications created after it.'),
    }, async ({ limit, since }, extra) => {
      const { listNotifications } = await import('@/lib/db/notifications')
      let sinceDate: Date | undefined
      if (since !== undefined) {
        sinceDate = new Date(since)
        if (Number.isNaN(sinceDate.getTime())) throw new Error('since must be an ISO timestamp, e.g. 2026-12-16T08:00:00Z')
      }
      const notifications = (await listNotifications(uid(extra), { limit, since: sinceDate })).map(({ id, eventType, title, summary, url, reason, readAt, createdAt, subjectType, subjectId }) =>
        ({ id, eventType, title, summary, url, reason, read: !!readAt, createdAt, subjectType, subjectId }))
      return json({ notifications, checkedAt: new Date().toISOString() })
    })
    tool('mark_notifications_done', 'Mark notifications done once handled (they leave My Work and the bell).', {
      ids: z.array(z.string()).min(1).max(100),
    }, async ({ ids }, extra) => {
      requireActingKey(extra)
      const { markDone } = await import('@/lib/db/notifications')
      await markDone(uid(extra), ids)
      return json({ done: ids.length })
    })
    tool('snooze_notifications', 'Snooze notifications until an ISO date or timestamp: they leave My Work and the bell, and come back when it passes.', {
      ids: z.array(z.string()).min(1).max(100),
      until: z.string().describe('ISO date or timestamp, in the future.'),
    }, async ({ ids, until }, extra) => {
      requireActingKey(extra)
      const at = new Date(until)
      if (Number.isNaN(at.getTime())) throw new Error('until must be an ISO date or timestamp, e.g. 2026-12-17')
      if (at.getTime() <= Date.now()) throw new Error('until must be in the future')
      const { snooze } = await import('@/lib/db/notifications')
      await snooze(uid(extra), ids, at)
      return json({ snoozed: ids.length, until: at.toISOString() })
    })

    // ── Comments & reviews ─────────────────────────────────────────────────
    tool('list_comments', 'Read the discussion on a spec, plan, work item, release or asset: threads with replies, kinds (comment/question/suggestion), mentions, resolution, the version each comment was written on, and for spec text anchors whether they still match (anchored/outdated).', {
      subjectType: z.enum(['spec', 'code_plan', 'work_item', 'release', 'asset']), subjectId: z.string(),
    }, async ({ subjectType, subjectId }, extra) => {
      const { listComments } = await import('@/lib/db/comments')
      return json(await listComments(subjectType, subjectId, uid(extra)))
    })
    tool('add_comment', 'Comment on a spec, plan, work item, release or asset, or reply to a thread (parentId). Use kind question/suggestion when it fits, anchor.quote to point at exact spec text, anchor.section (a slug from get_spec_outline) to anchor to a whole spec section, and mentionEmails to notify workspace members. Optional lens records which review lens produced the comment (id, name, sourceUrl?, commit?). On a spec, an optional pattern block records a pattern decision raised in review (patternId, patternName, sourceUrl?, decision: adopted|rejected|considered, reason) — a comment, never a spec edit. The body is rendered as GitHub-flavoured markdown (headings, lists, bold, code, tables; no raw HTML). Comments are marked as agent-authored.', {
      subjectType: z.enum(['spec', 'code_plan', 'work_item', 'release', 'asset']), subjectId: z.string(),
      body: z.string().min(1).max(10_000), parentId: z.string().optional(), kind: z.enum(['comment', 'question', 'suggestion']).optional(),
      anchor: z.object({ quote: z.string().min(1).max(1000).optional(), section: z.string().min(1).max(200).optional() }).optional(), mentionEmails: z.array(z.string()).max(20).optional(),
      channel: z.string().max(40).optional().describe('How the comment was given: voice, chat, cli or ide.'),
      lens: lensInput.optional().describe('The review lens that produced this comment.'),
      pattern: patternInput.optional().describe('A pattern decision raised by this comment on a spec.'),
    }, async ({ mentionEmails, ...data }, extra) => {
      requireActingKey(extra)
      const userId = uid(extra)
      const bounded = boundedCommenter(extra)
      if (bounded) {
        // Review and author keys discuss specs and plans only, in bounded comments.
        if (data.subjectType !== 'spec' && data.subjectType !== 'code_plan') {
          throw new Error(`${bounded} can comment on specs and code plans only.`)
        }
        if ((mentionEmails?.length ?? 0) > 3) {
          throw new Error(`${bounded} can mention at most 3 people per comment.`)
        }
        if (data.body.length > 4000) {
          throw new Error(`${bounded} can write comments of at most 4,000 characters.`)
        }
      }
      const { addComment } = await import('@/lib/db/comments')
      const mentions: string[] = []
      for (const email of mentionEmails ?? []) mentions.push(await resolveAssigneeEmail(userId, email))
      return json(await addComment({ ...data, mentions }, { id: userId, kind: 'agent' }))
    })
    tool('resolve_comment', 'Resolve (or reopen with resolved=false) a top-level comment thread, e.g. after addressing the feedback in a spec revision.', {
      id: z.string(), resolved: z.boolean().default(true),
    }, async ({ id, resolved }, extra) => {
      requireActingKey(extra)
      const userId = uid(extra)
      const bounded = boundedCommenter(extra)
      if (bounded) {
        // A review or author key resolves only its own threads, or threads on
        // a subject it reviews. Reopening follows the same rule.
        const { db } = await import('@/lib/db')
        const { comments, reviews, reviewParticipants } = await import('@/lib/db/schema')
        const [comment] = await db.select().from(comments).where(eq(comments.id, id))
        if (!comment) throw new Error('Comment not found')
        if (comment.authorId !== userId) {
          const reviewing = comment.subjectType === 'spec' || comment.subjectType === 'code_plan'
            ? await db.select({ id: reviewParticipants.id })
              .from(reviewParticipants)
              .innerJoin(reviews, eq(reviewParticipants.reviewId, reviews.id))
              .where(and(eq(reviewParticipants.userId, userId), eq(reviews.subjectType, comment.subjectType), eq(reviews.subjectId, comment.subjectId)))
              .limit(1)
            : []
          if (reviewing.length === 0) {
            throw new Error(`${bounded} can resolve only threads they started, or threads on a subject they review.`)
          }
        }
      }
      const { resolveComment } = await import('@/lib/db/comments')
      return json(await resolveComment(id, resolved, { id: userId, kind: 'agent' }))
    })
    tool('request_review', "Open a review on a spec or plan's current version. Without reviewerEmails, reviewers are suggested from responsibilities (area architects and code owners for specs; target code owners and engineering managers for plans); a guided or gated workflow always adds them. In a gated product, specs and plans can't be activated, and plan tasks can't be started, until an approval covers the current version. The review is marked retroactive when its work is already in flight or delivered; a completed plan can be reviewed only with retroactive: true, by an org admin or the product's architect or engineering manager. Recorded as requested via agent, with the key used. The note is rendered as markdown.", {
      subjectType: z.enum(['spec', 'code_plan']), subjectId: z.string(),
      reviewerEmails: z.array(z.string()).max(20).optional(), note: z.string().max(2000).optional(), dueAt: z.string().optional(),
      retroactive: z.boolean().optional().describe('Review work that already shipped (needed for a completed plan).'),
    }, async ({ reviewerEmails, ...data }, extra) => {
      requireWrite(extra)
      const userId = uid(extra)
      const { requestReview } = await import('@/lib/db/reviews')
      const reviewers = reviewerEmails ? await Promise.all(reviewerEmails.map(async (e) => ({ userId: await resolveAssigneeEmail(userId, e) }))) : undefined
      return json(await requestReview({ ...data, reviewers }, agent(extra)))
    })
    tool('get_review', "A spec or plan's review status: the open review (reviewers, why they were asked, required flags, each decision, the version it was made on and how it was recorded: decidedVia user or agent, ratified with its note), every decision recorded (history), earlier reviews, the last approved version, whether an approval still covers the current content, suggested reviewers, and what the key owner may do (viewer.canDecide, viewer.canRatify).", {
      subjectType: z.enum(['spec', 'code_plan']), subjectId: z.string(),
    }, async ({ subjectType, subjectId }, extra) => {
      const { getReviewSummary } = await import('@/lib/db/reviews')
      const { audience: _a, ...summary } = await getReviewSummary(subjectType, subjectId, uid(extra))
      // Through this key: a read-only or author key, or a product that blocks agent decisions, can't decide.
      // A review key can decide, but never ratify.
      const agentOk = canDecideKey(extra) && summary.agentDecisions === 'allowed'
      return json({ ...summary, viewer: { ...summary.viewer, canDecide: summary.viewer.canDecide && agentOk, canRatify: summary.viewer.canRatify && agentOk && !isReviewKey(extra) } })
    })
    tool('list_reviews', 'Open reviews visible to this key, optionally in one product, of one subject type, or only those waiting on the key owner. Each carries requestedVia, agentInvolved, retroactive and per-participant decidedVia/ratified.', {
      productId: z.string().optional(), subjectType: z.enum(['spec', 'code_plan']).optional(), awaitingMe: z.boolean().optional(),
    }, async ({ productId, subjectType, awaitingMe }, extra) => {
      const userId = uid(extra)
      const { listOpenReviews } = await import('@/lib/db/reviews')
      return json(await listOpenReviews(userId, { productIds: productId ? [productId] : undefined, subjectType, awaitingUserId: awaitingMe ? userId : undefined }))
    })
    tool('get_review_queue', "The key owner's review queue: the review side of My Work (same item keys, reasons, lenses and urls), across specs and code plans, ranked. Call with no arguments first: it returns a summary (sections with counts, the next 5 items, lenses, totals, and a suggestedPass for one sitting: the top items by rank, counted by section in rank order), never the whole queue. Then drill down with section, lens, productId, subjectType, limit (default 5, max 25) and cursor. Sections, first match wins: blocking (your required decision is the last thing holding up a gated activation or task start, or the review is overdue), look_again (content changed since you decided, or an approval you gave went stale), catch_up (work in flight or delivered with no approval: ratification candidates), requested, unrequested (no review yet, under your responsibility), optional. Rows carry rank, why (the reasons for the rank, to explain to the person), effort, bundleId (a plan and its queued specs travel together, specs first), deliveryState, versionsBehind (compare with get_spec_revision), waitingOn, canDecide and canRatify. Fetch a body with get_spec or get_code_plan only for the item being reviewed.", {
      productId: z.string().optional(),
      section: z.enum(REVIEW_SECTIONS).optional(),
      lens: z.enum(['developer', 'code_owner', 'architect', 'eng_manager']).optional(),
      subjectType: z.enum(['spec', 'code_plan']).optional(),
      limit: z.number().int().min(1).max(25).optional(),
      cursor: z.string().optional(),
    }, async (filters, extra) => {
      const { getReviewQueue } = await import('@/lib/db/my-work')
      const result = await getReviewQueue(uid(extra), filters)
      if (canDecideKey(extra)) {
        // A review key decides in review sittings but never ratifies.
        if (isReviewKey(extra)) {
          const noRatify = <T extends { canDecide: boolean; canRatify: boolean }>(rows: T[]) => rows.map((r) => ({ ...r, canRatify: false }))
          return json('items' in result ? { ...result, items: noRatify(result.items) } : { ...result, next: noRatify(result.next) })
        }
        return json(result)
      }
      // A read-only or author key can read the queue but not decide anything in it.
      const note = isAuthorKey(extra)
        ? 'This API key is author-only; decisions need a key with review or write scope.'
        : 'This API key is read-only; decisions need a key with write scope.'
      const readOnly = <T extends { canDecide: boolean; canRatify: boolean }>(rows: T[]) => rows.map((r) => ({ ...r, canDecide: false, canRatify: false, note }))
      return json('items' in result ? { ...result, items: readOnly(result.items) } : { ...result, next: readOnly(result.next) })
    })
    tool('defer_review_item', "Defer one of the key owner's queued reviews until an ISO date or until the subject's content changes (or both): it leaves their queue and suggestedPass, and comes back when the time passes or the content changes. Per person; the review itself is untouched. Pass the reviewId from a queue row.", {
      reviewId: z.string(),
      until: z.string().optional().describe('ISO date or timestamp, in the future.'),
      untilChanged: z.boolean().optional().describe('Come back when the subject content changes.'),
    }, async ({ reviewId, until, untilChanged }, extra) => {
      requireActingKey(extra)
      const { deferReview } = await import('@/lib/db/deferrals')
      return json(await deferReview(uid(extra), reviewId, { until, untilChanged }))
    })
    tool('undefer_review_item', "Cancel the key owner's deferral of a review (made with defer_review_item), so it comes back into their queue and suggestedPass right away. Per person; the review itself and other people's deferrals are untouched. Safe to repeat: with nothing deferred it succeeds with undeferred: false. Pass the reviewId from a queue row or from the defer_review_item result.", {
      reviewId: z.string(),
    }, async ({ reviewId }, extra) => {
      requireActingKey(extra)
      const { undeferReview } = await import('@/lib/db/deferrals')
      return json(await undeferReview(uid(extra), reviewId))
    })
    tool('decide_review', "Record the key owner's own decision on a review they are a reviewer on: approved, changes_requested (note required) or commented. Only record a decision the person has explicitly stated for this review; it is stored and shown as agent-recorded, with this key. expectedVersion is the version the person reviewed and is refused once the content has changed. ratified: true records an approval that was given outside CodePlans (org admins, the product's architects and engineering managers only) and needs ratificationNote: who approved, when and through what channel. Refused when the product blocks agent decisions.", {
      reviewId: z.string(),
      decision: z.enum(['approved', 'changes_requested', 'commented']),
      expectedVersion: z.number().int().positive(),
      note: z.string().max(2000).optional(),
      ratified: z.boolean().optional(),
      ratificationNote: z.string().max(2000).optional(),
      channel: z.string().max(40).optional().describe('How the decision was given: voice, chat, cli or ide.'),
      lens: lensInput.optional().describe('The review lens that produced this decision.'),
    }, async ({ reviewId, decision, expectedVersion, note, ratified, ratificationNote, channel, lens }, extra) => {
      requireActingKey(extra)
      if (isReviewKey(extra) && ratified) {
        // Ratification vouches for an approval given outside CodePlans; a
        // review key can't vouch for anyone.
        throw new Error("Review keys can't ratify approvals — record the approval itself, or ratify from the app.")
      }
      const actor = agent(extra)
      const { decideReview } = await import('@/lib/db/reviews')
      const { checkActivation } = await import('@/lib/db/workflow')
      const result = await decideReview(reviewId, decision, note, actor, { expectedVersion, ratified, ratificationNote, channel, lens })
      const { db } = await import('@/lib/db')
      const review = await db.query.reviews.findFirst({ where: (r, { eq }) => eq(r.id, reviewId) })
      const activation = review ? await checkActivation({ subjectType: review.subjectType as 'spec' | 'code_plan', subjectId: review.subjectId, transition: 'activate', actor }) : null
      return json({ reviewId, ...result, canActivate: !!activation?.allowed && result.approvedNow, activationBlockedBy: activation && !activation.allowed ? activation.reasons : [] })
    })
    tool('approve_spec', "Approve one or more specs as the key owner in one call, and optionally activate them. Only include specs the person has explicitly approved. Each item names the version the person reviewed (expectedVersion); a changed spec is refused. With no open review, one is opened with the key owner as a required reviewer (marked retroactive when the work is in flight or delivered); in guided and gated products the suggested reviewers join it, so one approval doesn't bypass them. ratified: true (with ratificationNote: who approved, when, through what channel) records an approval given outside CodePlans; org admins, architects and engineering managers only. With activate: true, a spec whose review is now approved is activated through the normal activation check; one still waiting on other required reviewers is not. Results are per item (approved, alreadyApproved, activated, reviewState, retroactive, stillWaitingOn, error); one failing item does not undo the others. Safe to repeat. Every approval is stored and shown as agent-recorded.", {
      items: z.array(z.object({
        specId: z.string(), expectedVersion: z.number().int().positive(), note: z.string().max(2000).optional(),
        ratified: z.boolean().optional(), ratificationNote: z.string().max(2000).optional(),
      })).min(1).max(50),
      activate: z.boolean().default(false),
      channel: z.string().max(40).optional().describe('How the approvals were given: voice, chat, cli or ide.'),
    }, async ({ items, activate, channel }, extra) => {
      requireActingKey(extra)
      if (isReviewKey(extra)) {
        // Bounded approving: no activation, no vouching, and a small batch
        // the person has heard and confirmed.
        if (activate) {
          throw new Error("Review keys can't activate specs. Approve without activate, then activate from the app.")
        }
        if (items.some((item) => item.ratified)) {
          throw new Error("Review keys can't ratify approvals — record the approval itself, or ratify from the app.")
        }
        if (items.length > 5) {
          throw new Error('Review keys can approve at most 5 specs per call.')
        }
      }
      const actor = agent(extra)
      const { approveSpec } = await import('@/lib/db/reviews')
      const results = []
      for (const item of items) results.push(await approveSpec(item, actor, { activate, channel }))
      return json({ results })
    })
    tool('withdraw_review', 'Withdraw an open review (the requester, the author, the product\'s engineering managers or an org admin). Decisions so far stay in its history. Recorded as withdrawn via agent.', {
      reviewId: z.string(),
    }, async ({ reviewId }, extra) => {
      requireWrite(extra)
      const { withdrawReview } = await import('@/lib/db/reviews')
      return json(await withdrawReview(reviewId, agent(extra)))
    })
    tool('add_reviewers', 'Add reviewers to an open review by email (same people as withdraw_review may). required defaults to what their responsibility suggests. Recorded as added via agent.', {
      reviewId: z.string(), reviewers: z.array(z.object({ email: z.string(), required: z.boolean().optional() })).min(1).max(20),
    }, async ({ reviewId, reviewers }, extra) => {
      requireWrite(extra)
      const userId = uid(extra)
      const { addReviewers } = await import('@/lib/db/reviews')
      const resolved = await Promise.all(reviewers.map(async (r) => ({ userId: await resolveAssigneeEmail(userId, r.email), required: r.required })))
      return json(await addReviewers(reviewId, resolved, agent(extra)))
    })
    tool('remove_reviewer', "Take a reviewer off an open review by email. A review keeps at least one reviewer, and in a guided or gated product the reviewers a responsibility made required stay. Recorded in the audit log as removed via agent.", {
      reviewId: z.string(), email: z.string(),
    }, async ({ reviewId, email }, extra) => {
      requireWrite(extra)
      const userId = uid(extra)
      const { removeReviewer } = await import('@/lib/db/reviews')
      return json(await removeReviewer(reviewId, await resolveAssigneeEmail(userId, email), agent(extra)))
    })
    tool('list_specs', 'List visible specs, optionally filtered by product, exact target association, open specType taxonomy, status, reviewState, deliveryState, or needsApproval (current content not covered by an approval; superseded and archived excluded). targetType and targetId must be supplied together. Rows carry reviewState, reviewId (open or most recent review), agentInvolved, approvedNow, lastApprovedVersion, deliveryState (from plans linked with creates/revises: not_started, in_flight, delivered) and plans { draft, active, completed }. Returns { items, total, nextCursor }: compact rows without the body by default (fetch one with get_spec), or full rows with links via fields: "full". Pass nextCursor back as cursor for the next page. For a review sweep use get_review_queue.', {
      productId: z.string().optional(), targetType: specTargetType.optional(), targetId: z.string().optional(), specType: z.string().optional(),
      status: z.array(z.enum(SPEC_STATUSES)).optional(),
      reviewState: z.array(z.enum(SUBJECT_REVIEW_STATES)).optional(),
      deliveryState: z.array(z.enum(DELIVERY_STATES)).optional(),
      needsApproval: z.boolean().optional(),
      fields: z.enum(['compact', 'full']).default('compact'),
      limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
      cursor: z.string().optional(),
    }, async ({ fields, limit, cursor, ...filters }, extra) => {
      const page = paginate(await listSpecsWithReview(uid(extra), filters), { limit, cursor })
      return json(fields === 'full' ? page : { ...page, items: page.items.map(compactSpec) })
    })

    tool('search', 'Find products, assets, code plans, tasks, work items, specs and releases by text across every product you can see. Every word must appear (case-insensitive) in the title, text or external key (e.g. JIRA-142); use "quotes" for a phrase. Title matches rank first, then most recently updated. Returns { results, counts } with up to `limit` results per type; each result has type, id, title, snippet, url, productId, productName, status, key and, for tasks, the plan title as context. Use the get_* tools to read a result in full.', {
      query: z.string().min(2),
      types: z.array(z.enum(SEARCH_TYPES)).optional(),
      productId: z.string().optional(),
      limit: z.number().int().min(1).max(50).default(10),
    }, async ({ query, types, productId, limit }, extra) => {
      const { results, counts } = await search(uid(extra), query, { types, productId, limit, withCounts: true })
      return json({ results, counts })
    })

    // ── Read tools ─────────────────────────────────────────────────────────
    tool(
      'list_products',
      'List all products visible to this API key, with asset and active-plan counts.',
      {},
      async (_args, extra) => json(await getProducts(uid(extra))),
    )

    tool(
      'get_product',
      'Get one product by slug: its assets (with health and tech-debt scores) and dependency edges.',
      { slug: z.string() },
      async ({ slug }, extra) => {
        const product = await getProduct(slug, uid(extra))
        if (!product) return json({ error: 'Product not found or not accessible' })
        const dependencies = await getProductDependencyEdges(product.id)
        return json({ ...product, dependencies })
      },
    )

    tool(
      'list_work_items',
      'List work items (features, bugs, UX issues, tech debt), newest activity first, with optional filters. Returns { items, total, nextCursor }. Rows are compact by default (id, title, type, severity, status, asset, area, tags, origin, triage state, external key, how many tasks it has and how many are done); pass fields: "full" for descriptions and linked plans. Pass nextCursor back as cursor for the next page.',
      {
        productId: z.string().optional(),
        type: z.enum(['feature', 'bug', 'enhancement', 'ux', 'tech_debt']).optional(),
        status: z.enum(['open', 'planned', 'in_progress', 'resolved', 'wont_do']).optional(),
        severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        origin: z.enum(['internal', 'external']).optional().describe('external = from an outside report (see import_work_items)'),
        triageState: triageStateSchema.optional(),
        tag: z.string().optional().describe('Only items carrying this exact tag'),
        planId: z.string().optional(),
        assetId: z.string().optional(),
        fields: z.enum(['compact', 'full']).default('compact'),
        limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
        cursor: z.string().optional(),
      },
      async ({ fields, limit, cursor, ...filters }, extra) => {
        const page = paginate(await getWorkItems(uid(extra), filters), { limit, cursor })
        return json(fields === 'full' ? page : { ...page, items: page.items.map(compactWorkItem) })
      },
    )

    tool(
      'get_work_item',
      'Full detail for one work item: description, linked plans, and its tasks in the order to do them.',
      { id: z.string() },
      async ({ id }, extra) => {
        const item = await getWorkItem(id, uid(extra))
        if (!item) return json({ error: 'Work item not found or not accessible' })
        return json({ ...item, tasks: (await getTasks(uid(extra), { workItemId: id })).map(taskRow) })
      },
    )

    tool(
      'get_tech_debt_register',
      'Open tech-debt work items grouped by asset, most-indebted assets first.',
      { productId: z.string().optional() },
      async ({ productId }, extra) => {
        const items = await getWorkItems(uid(extra), { type: 'tech_debt', productId })
        const open = items.filter((i) => ['open', 'planned', 'in_progress'].includes(i.status))
        const byAsset = new Map<string, typeof open>()
        for (const item of open) {
          const key = item.assetName ?? 'Unassigned'
          byAsset.set(key, [...(byAsset.get(key) ?? []), item])
        }
        return json(
          [...byAsset.entries()]
            .sort((a, b) => b[1].length - a[1].length)
            .map(([asset, assetItems]) => ({ asset, count: assetItems.length, items: assetItems })),
        )
      },
    )

    tool(
      'list_code_plans',
      'List code plans with progress, optionally filtered by product/status/type. A plan with `stale` set looks finished but is not completed (all_tasks_done: active with every task done; release_shipped: its release shipped): close it out with complete_plan. fields: "compact" leaves out descriptions and returns { items, total, nextCursor }, a page at a time; use it unless you need every description. "full" (the default) returns one array of everything.',
      {
        productId: z.string().optional(),
        status: z.enum(['draft', 'active', 'completed', 'cancelled']).optional(),
        type: z.enum(['refactor', 'feature', 'improvement', 'bugfix']).optional(),
        stale: z.boolean().optional().describe('true: only plans that look finished but are not completed'),
        fields: z.enum(['compact', 'full']).default('full'),
        limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe('With compact'),
        cursor: z.string().optional().describe('With compact'),
      },
      async ({ stale, fields, limit, cursor, ...filters }, extra) => {
        const plans = (await getCodePlans(uid(extra), filters)).filter((p) => stale === undefined || !!p.stale === stale)
        if (fields !== 'compact') return json(plans)
        const page = paginate(plans, { limit, cursor })
        return json({ ...page, items: page.items.map(compactPlan) })
      },
    )

    tool(
      'get_code_plan',
      'Full detail for one code plan: tasks, per-asset branches/PRs, linked work items, and impacted (dependent) assets. Tasks come in the order to do them: first the plan\'s own (codePlanId set), then each linked work item\'s (workItemId and workItemTitle set). unplannedWorkItemCount is how many open linked work items have no tasks yet.',
      { id: z.string() },
      async ({ id }, extra) => {
        const userId = uid(extra)
        const plan = await getCodePlan(id, userId)
        if (!plan) return json({ error: 'Plan not found or not accessible' })
        const [impactedAssets, linkedWorkItems] = await Promise.all([
          getImpactedAssets(id),
          getWorkItems(userId, { planId: id }),
        ])
        const { workItemGroups: _groups, ...detail } = plan
        return json({ ...detail, impactedAssets, linkedWorkItems })
      },
    )

    // ── Product & asset management ─────────────────────────────────────────
    tool(
      'get_modeling_guide',
      'How to break a codebase (especially a monorepo) into CodePlans products, assets, and dependency edges, and how to plan a work item as tasks before working on it. Read this before bulk-creating assets or planning work.',
      {},
      async () => json({
        boundaries: {
          rule: 'A product is something you SHIP, VERSION, and GRANT ACCESS TO as a unit. An asset is something you CHANGE. When in doubt, prefer fewer products with more assets — assets are movable (move_asset); products are commitments (access control, plans, and releases all scope by product, and releases exist to coordinate a revision ACROSS assets — products drawn too small make coordinated releases impossible to express).',
          examples: [
            'Single SaaS (one app + API + shared libs + datastores): ONE product, many assets — even at 30-40 assets. Use layers for internal structure.',
            'Portfolio (web platform + mobile apps on app-store trains + public API with its own versioning contract): several products — each genuinely ships on its own cadence to its own audience.',
            'Monorepo: orthogonal — model the shipping boundary, not the folder structure (repoPath maps folders).',
            'Internal platform consumed by other teams on its own version contract: a product — that is an audience.',
          ],
          refining: 'Audit the Atlas → assign explicit layers (update_asset) → move_asset where a boundary was drawn wrong (blocked while draft/active plans target the asset; work items follow; history is preserved) → re-check the map.',
        },
        layers: {
          purpose: 'A layer describes where an asset sits INSIDE its product — structure, not boundary. Layers drive the Atlas map columns for single-product systems. Free text; prefer the taxonomy.',
          taxonomy: ['edge', 'frontend', 'backend', 'domain', 'data', 'infra', 'shared'],
          defaults: 'Unset layers display a default from asset type (app→frontend, service→backend, datastore→data, platform→infra, library→shared). Set explicit layers where the default is wrong — e.g. a library that is really domain logic gets layer "domain".',
        },
        specs: 'Native GFM documents owned by one product. Recommended specType values: feature, ux, test, workflow, schema, api, architecture, integration, ops; custom strings and area are supported. Use create_spec/link_spec; specUrl is deprecated and read-only. Use update_spec for edits and supersede_spec for changed approaches.',
        reviewSweep: [
          'get_review_queue with no arguments: tell the person what is waiting by section and propose a pass (suggestedPass).',
          'Take the next few items in rank order. Read each subject (get_spec / get_code_plan), its bundle, and the pinned revision when versionsBehind is set (get_spec_revision). Summarise what it commits to and what was delivered, and say why it is ranked there (why).',
          'The person states a decision per item. Record exactly those with approve_spec or decide_review, each with the version they read; ask for a ratificationNote (who approved, when, through what channel) where approval was given outside CodePlans.',
          'Fetch the next few (section, limit, cursor). Stop when the person does.',
          'Report what was recorded, what still waits on other reviewers (stillWaitingOn / waitingOn), and what failed.',
          'Never record a decision the person has not stated for that item. Every decision you record is stored and shown as recorded through an agent, with this key.',
        ],
        product: 'A planning boundary, not a repo boundary. One product can span repos; a monorepo can host several products. Shared platform libraries serving multiple products go in a dedicated Platform product — cross-product dependency edges and impact analysis work.',
        planning: {
          rule: 'A work item says WHAT is wanted. Its tasks say HOW: the technical steps to build it, in order. Plan every item as at least one task before working on it.',
          flow: [
            'File or find the work item (create_work_item, list_work_items, get_work_item).',
            'Read the code it touches, then plan it: plan_work_item with the ordered steps. This works before the item is in any code plan.',
            'Link it to the code plan that delivers it (link_work_item_to_plan, or workItemIds on create_code_plan). Its tasks show in that plan. Leave follow-ups the plan will not deliver unlinked.',
            'Add work that serves the whole plan (setup, installs, a release step) with create_task and codePlanId.',
            'activate_plan. It refuses while an open linked item has no tasks.',
            'Work the tasks in order with update_task_status. Starting the first one moves the item to in_progress. Resolve the item yourself once its tasks are done and it is delivered.',
          ],
          goodTasks: 'One concrete change each, small enough to finish and check in one go, named after what changes ("Add position column and backfill"), with details in the description. Include tests and docs. Do not create a task that only repeats the item title, unless the item really is one step.',
        },
        assetTest: 'Model something as an asset only if: (a) code plans will target it, (b) tech debt will be registered against it, or (c) it must appear in blast-radius reports. Assets are coordination units, not folders.',
        tiers: [
          'Apps: always their own asset (repoPath: apps/<name> in monorepos).',
          'Services (deployable units, incl. internal/MCP services): always their own asset.',
          'Keystone libraries (high-fanout or high-churn: UI kit, data-access, auth, shared schema): own asset each — usually 5-8, not 30.',
          'Long-tail libraries: cluster into 2-4 domain-group assets (e.g. "Shared Libs — Domain Utils", repoPath: packages/). Use the work item `area` field (e.g. packages/date-helpers) for lib-level precision inside a cluster.',
        ],
        promotion: 'Start coarse; split a library out of its cluster only when it repeatedly accumulates debt items or becomes a plan target. Promoting later is cheap (create_asset, re-point work items via update_work_item assetId, add edges); pruning over-modeled assets is not.',
        dependencies: 'Map coordination risk, not the import graph — your build tool already knows every import. Add an edge only where a change genuinely forces cross-asset coordination. Impact analysis is only trusted when curated.',
        monorepoCaveat: 'PRs are per-repo: a cross-library plan in one monorepo shares one PR across its plan-asset rows. Put the PR URL on the primary target and use notes on the others; this argues for FEWER assets, not more.',
        workflow: 'Recommended flow: read the workspace graph (pnpm-workspace/nx/turbo), propose the tiered asset list and 10-25 dependency edges to the user for approval BEFORE creating anything, then create_product/create_asset/add_asset_dependency in one pass, and finish by reading get_product back to verify.',
      }),
    )
    tool(
      'create_product',
      'Create a product in your workspace. Create a product ONLY for something shipped, versioned, and access-controlled as a unit — subsystems of one shippable system are assets (with layers), not products. A product is a PLANNING boundary, not a repo boundary — one product may span several repos, and shared platform libraries serving multiple products belong in their own "Platform" product (cross-product dependency edges work).',
      { name: z.string(), description: z.string().default(''), tags: z.array(z.string()).default([]), slug: z.string().optional() },
      async ({ name, slug, ...rest }, extra) => {
        requireWrite(extra)
        const userId = uid(extra)
        const { db } = await import('@/lib/db')
        const { users } = await import('@/lib/db/schema')
        const { eq } = await import('drizzle-orm')
        const profile = await db.query.users.findFirst({ where: eq(users.id, userId) })
        if (!(await canCreateProductIn(userId, profile?.organizationId))) return json({ error: VIEW_ONLY_MESSAGE })
        const finalSlug = slug ?? name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        return json(await createProduct(
          { name, slug: finalSlug, organizationId: profile?.organizationId ?? undefined, ...rest },
          userId,
        ))
      },
    )

    tool(
      'update_product',
      'Update a product (name, description, tags). Only the product\'s creator, or an org owner/admin, may update it.',
      { id: z.string(), name: z.string().optional(), description: z.string().optional(), tags: z.array(z.string()).optional() },
      async ({ id, ...data }, extra) => {
        await requireWriteTo(extra, { productId: id })
        const row = await updateProduct(id, data, uid(extra))
        return json(row ?? { error: 'Not found, or only the product\'s creator or an org owner/admin can update it' })
      },
    )

    tool(
      'archive_product',
      "Archive a product — the delete-equivalent action for products, and the highest blast radius in the schema. Hides the product and everything beneath it (assets, code plans, releases, work items, specs) from lists, pickers, and Atlas — none of them are deleted, modified, or unlinked, they simply stop resolving through the normal access check until restored. An archived product also stops accepting new writes (create_asset, create_code_plan, etc. will report it as not found). Reversible via restore_product. Only the product's creator, or an org owner/admin, may archive it.",
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { productId: id })
        const userId = uid(extra)
        const visible = await getProducts(userId, id)
        if (visible.length === 0) return json({ error: 'Product not found, not accessible, or already archived' })
        if (!(await canDeleteProduct(userId, id))) {
          return json({ error: "Only the product's creator, or an org owner/admin, can archive it." })
        }
        const product = visible[0]
        const archived = await archiveProduct(id, { id: userId, kind: 'agent' })
        if (!archived) return json({ error: 'Product not found' })
        return json({
          archived: true,
          id,
          assetCount: product.assetCount,
          planCount: product.planCount,
          releaseCount: product.releaseCount,
          workItemCount: product.workItemCount,
          specCount: product.specCount,
          note: 'None of the above were deleted, modified, or unlinked — they keep existing exactly as they were, just unreachable through the normal access check until restored.',
        })
      },
    )

    tool(
      'list_product_people',
      "Who holds which responsibility on a product: engineering managers, architects (optionally per area), contributors, and code owners derived from asset owners. assignable lists everyone who can open the product, with the email to use as an owner, assignee or reviewer. Responsibilities route reviews and notifications; they don't grant permissions.",
      { productId: z.string() },
      async ({ productId }, extra) => {
        const { getProductPeople } = await import('@/lib/db/responsibilities')
        const people = await getProductPeople(productId, uid(extra))
        return json({ ...people, assignable: await getProductAudience(productId) })
      },
    )

    tool(
      'assign_responsibility',
      "Give a workspace member a responsibility on a product: eng_manager, architect (area optional, matching specs.area) or contributor. Code owners are set per asset with update_asset ownerEmails. Only org owners/admins and the product's engineering managers may assign.",
      {
        productId: z.string(),
        email: z.string(),
        responsibility: z.enum(['eng_manager', 'architect', 'contributor']),
        area: z.string().optional(),
      },
      async ({ productId, email, responsibility, area }, extra) => {
        requireWrite(extra)
        const userId = uid(extra)
        const { addProductMember } = await import('@/lib/db/responsibilities')
        const memberId = await resolveAssigneeEmail(userId, email)
        if (!memberId) return json({ error: `No workspace member with email ${email}` })
        return json(await addProductMember({ productId, userId: memberId, responsibility, area }, { id: userId, kind: 'agent' }))
      },
    )

    tool(
      'remove_responsibility',
      'Remove a responsibility assignment by its id (from list_product_people).',
      { id: z.string() },
      async ({ id }, extra) => {
        requireWrite(extra)
        const { removeProductMember } = await import('@/lib/db/responsibilities')
        return json((await removeProductMember(id, { id: uid(extra), kind: 'agent' })) ?? { error: 'Assignment not found' })
      },
    )

    tool(
      'restore_product',
      'Restore a previously archived product, making it and everything beneath it visible and writable again. Same authorization as archive_product.',
      { id: z.string() },
      async ({ id }, extra) => {
        requireWrite(extra)
        const userId = uid(extra)
        const { db } = await import('@/lib/db')
        const { products } = await import('@/lib/db/schema')
        const { eq } = await import('drizzle-orm')
        const archived = await db.query.products.findFirst({ where: eq(products.id, id) })
        if (!(await canDeleteProduct(userId, id)) || !(await canCreateProductIn(userId, archived?.organizationId))) {
          return json({ error: "Only the product's creator, or an org owner/admin, can restore it." })
        }
        const restored = await restoreProduct(id, { id: userId, kind: 'agent' })
        return json(restored ?? { error: 'Product not found' })
      },
    )

    tool(
      'create_asset',
      'Add an asset to a product. Assets are COORDINATION units, not a folder inventory — model something only if plans will target it, debt will be registered against it, or it belongs in blast-radius reports. Apps and services: always. Libraries: only high-fanout/high-churn ones individually; cluster the long tail into domain-group assets (work items use their `area` field for lib-level precision inside a cluster). Use repoPath for monorepo folders, and `layer` (edge/frontend/backend/domain/data/infra/shared) for where the asset sits inside the product — subsystems are assets with layers, not new products. Call get_modeling_guide for the full heuristic.',
      {
        productId: z.string(),
        name: z.string(),
        type: z.enum(['app', 'service', 'library', 'datastore', 'platform']),
        description: z.string().default(''),
        tags: z.array(z.string()).default([]),
        repositoryUrl: z.string().optional(),
        repoPath: z.string().optional(),
        documentationUrl: z.string().optional(),
        layer: z.string().optional(),
        ownerEmails: z.array(z.string()).optional(),
      },
      async ({ ownerEmails, ...args }, extra) => {
        await requireWriteTo(extra, { productId: args.productId })
        await assertProductAccess(uid(extra), args.productId)
        // An unknown address must fail before anything is created.
        const ownerIds = ownerEmails && (await Promise.all(ownerEmails.map((e) => resolveAssigneeEmail(uid(extra), e))))
        const asset = await createAsset(args, { id: uid(extra), kind: 'agent' })
        if (ownerIds) await setAssetOwners(asset.id, ownerIds, { id: uid(extra), kind: 'agent' })
        return json(asset)
      },
    )

    tool(
      'update_asset',
      'Update an asset: description, notes (freeform ideation doc, markdown), tags, health, manual tech-debt score, repo details, layer (edge/frontend/backend/domain/data/infra/shared — where it sits inside the product), owners (ownerEmails replaces the full owner set; [] clears it).',
      {
        id: z.string(),
        name: z.string().optional(),
        description: z.string().optional(),
        notes: z.string().optional(),
        tags: z.array(z.string()).optional(),
        health: z.enum(['healthy', 'warning', 'critical']).optional(),
        techDebtScore: z.number().int().min(0).max(100).optional(),
        repositoryUrl: z.string().optional(),
        repoPath: z.string().optional(),
        documentationUrl: z.string().optional(),
        layer: z.string().optional(),
        ownerEmails: z.array(z.string()).optional(),
      },
      async ({ id, ownerEmails, ...data }, extra) => {
        await requireWriteTo(extra, { assetId: id })
        const options = await getAssetOptions(uid(extra))
        if (!options.some((a) => a.id === id)) return json({ error: 'Asset not found or not accessible' })
        if (ownerEmails !== undefined) {
          const ownerIds = await Promise.all(ownerEmails.map((e) => resolveAssigneeEmail(uid(extra), e)))
          await setAssetOwners(id, ownerIds, { id: uid(extra), kind: 'agent' })
        }
        return json(await updateAsset(id, data, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'move_asset',
      'Move an asset to another product — model refactoring for when a boundary was drawn wrong. Blocked while draft/active plans target the asset (the error lists them; retarget or complete first). Work items follow the asset; history (release stamps, completed-plan links, capabilities, design log) is preserved untouched.',
      { assetId: z.string(), targetProductId: z.string() },
      async ({ assetId, targetProductId }, extra) => {
        await requireWriteTo(extra, { assetId }, { productId: targetProductId })
        const userId = uid(extra)
        const options = await getAssetOptions(userId)
        if (!options.some((a) => a.id === assetId)) return json({ error: 'Asset not found or not accessible' })
        await assertProductAccess(userId, targetProductId)
        return json(await moveAsset(assetId, targetProductId, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'get_asset',
      'Full asset context: description, notes, owners, debt score breakdown, linked code plans (with per-plan notes/PRs), and dependency edges in both directions.',
      { id: z.string() },
      async ({ id }, extra) => {
        const detail = await getAssetDetail(id, uid(extra))
        if (!detail) return json({ error: 'Asset not found or not accessible' })
        return json(detail)
      },
    )

    tool(
      'archive_asset',
      "Archive an asset — the delete-equivalent action for assets. Hides it from asset lists/pickers and Atlas, but does NOT delete it or touch anything referencing it: work items, tasks, dependency edges, plan/release links all keep their reference (they just can no longer be newly assigned to it). Reversible via restore_asset. Only the asset's creator/owner, or an org owner/admin, may archive it.",
      { id: z.string(), reason: z.string().optional() },
      async ({ id, reason }, extra) => {
        await requireWriteTo(extra, { assetId: id })
        const userId = uid(extra)
        const options = await getAssetOptions(userId)
        if (!options.some((a) => a.id === id)) return json({ error: 'Asset not found, not accessible, or already archived' })
        if (!(await canDeleteAsset(userId, id))) {
          return json({ error: "Only the asset's creator/owner, or an org owner/admin, can archive it." })
        }
        const { db } = await import('@/lib/db')
        const { workItems, tasks, assetDependencies, codePlanAssets, releaseAssets } = await import('@/lib/db/schema')
        const { eq, or } = await import('drizzle-orm')
        const [workItemRows, taskRows, depRows, planAssetRows, releaseAssetRows] = await Promise.all([
          db.select({ id: workItems.id }).from(workItems).where(eq(workItems.assetId, id)),
          db.select({ id: tasks.id }).from(tasks).where(eq(tasks.assetId, id)),
          db.select({ id: assetDependencies.id }).from(assetDependencies).where(or(eq(assetDependencies.sourceAssetId, id), eq(assetDependencies.targetAssetId, id))),
          db.select({ id: codePlanAssets.id }).from(codePlanAssets).where(eq(codePlanAssets.assetId, id)),
          db.select({ id: releaseAssets.id }).from(releaseAssets).where(eq(releaseAssets.assetId, id)),
        ])
        const archived = await archiveAsset(id, reason, { id: userId, kind: 'agent' })
        if (!archived) return json({ error: 'Asset not found' })
        return json({
          archived: true,
          id,
          referencedByWorkItemCount: workItemRows.length,
          referencedByTaskCount: taskRows.length,
          dependencyEdgeCount: depRows.length,
          planTargetCount: planAssetRows.length,
          releaseStampCount: releaseAssetRows.length,
          note: 'None of the above were deleted or unlinked — they keep referencing this asset, it just no longer appears in lists or pickers until restored.',
        })
      },
    )

    tool(
      'restore_asset',
      'Restore a previously archived asset, making it visible again in lists, pickers, and Atlas. Same authorization as archive_asset.',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { assetId: id })
        const userId = uid(extra)
        if (!(await canDeleteAsset(userId, id))) {
          return json({ error: "Only the asset's creator/owner, or an org owner/admin, can restore it." })
        }
        const restored = await restoreAsset(id, { id: userId, kind: 'agent' })
        return json(restored ?? { error: 'Asset not found' })
      },
    )

    tool(
      'add_asset_dependency',
      'Record that one asset depends on / integrates with / aggregates another — powers plan impact analysis. Map COORDINATION RISK, not the import graph: only edges where a change forces cross-asset coordination. Twenty curated edges beat two hundred stale ones.',
      {
        sourceAssetId: z.string(),
        targetAssetId: z.string(),
        dependencyType: z.enum(['depends_on', 'integrates_with', 'aggregates']).default('depends_on'),
        description: z.string().optional(),
      },
      async (args, extra) => {
        await requireWriteTo(extra, { assetId: args.sourceAssetId }, { assetId: args.targetAssetId })
        const options = await getAssetOptions(uid(extra))
        const ids = new Set(options.map((a) => a.id))
        if (!ids.has(args.sourceAssetId) || !ids.has(args.targetAssetId)) {
          return json({ error: 'One or both assets not found or not accessible' })
        }
        const edge = await createAssetDependency(args, { id: uid(extra), kind: 'agent' })
        return json(edge ?? { error: 'Self-dependencies are not allowed' })
      },
    )

    tool(
      'remove_asset_dependency',
      'Remove a dependency edge by its id (see get_product dependencies).',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { assetDependencyId: id })
        return json((await deleteAssetDependency(id, { id: uid(extra), kind: 'agent' })) ?? { error: 'Edge not found' })
      },
    )

    // ── Plan lifecycle & targets ───────────────────────────────────────────
    tool(
      'update_code_plan',
      'Edit a plan: title, description, type, tags, deadline, or owner (use create_spec/link_spec for specs).',
      {
        id: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        type: z.enum(['refactor', 'feature', 'improvement', 'bugfix']).optional(),
        tags: z.array(z.string()).optional(),
        deadline: z.string().optional(),
        ownerEmail: z.string().nullable().optional(),
      },
      async ({ id, ownerEmail, ...data }, extra) => {
        await requireWriteTo(extra, { codePlanId: id })
        if (!(await getCodePlan(id, uid(extra)))) return json({ error: 'Plan not found or not accessible' })
        const ownerId =
          ownerEmail === undefined ? undefined
          : ownerEmail === null ? null
          : await resolveAssigneeEmail(uid(extra), ownerEmail)
        return json(await updateCodePlan(id, { ...data, ...(ownerId !== undefined ? { ownerId } : {}) }, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'activate_plan',
      'Move a draft code plan to active, so work can start. Every open work item linked to it must be planned as at least one task first (plan_work_item): otherwise this refuses and lists the unplanned items. Unlink an item this plan will not deliver. Set allowUnplannedWorkItems only when the person has said to go ahead without a breakdown.',
      { id: z.string(), allowUnplannedWorkItems: z.boolean().default(false) },
      async ({ id, allowUnplannedWorkItems }, extra) => {
        await requireWriteTo(extra, { codePlanId: id })
        const plan = await getCodePlan(id, uid(extra))
        if (!plan) return json({ error: 'Plan not found or not accessible' })
        const unplanned = plan.status === 'active' || allowUnplannedWorkItems ? [] : unplannedWorkItems(plan.workItemGroups, plan.tasks)
        if (unplanned.length) {
          return json({
            error: `Not activated: ${unplanned.length === 1 ? 'a linked work item has' : `${unplanned.length} linked work items have`} no tasks yet (${unplanned.map((i) => `"${i.title}"`).join(', ')}). Break each one into the technical steps to build it with plan_work_item, at least one task, then activate. Unlink any this plan will not deliver.`,
            unplannedWorkItems: unplanned.map(({ id, title, type, status }) => ({ id, title, type, status })),
          })
        }
        return json(await updateCodePlan(id, { status: 'active' }, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'complete_plan',
      'Mark a code plan completed. Also posts completion comments to mirrored tracker issues linked to it. Completing does NOT resolve linked work items by default: the result lists the ones still open in openLinkedWorkItems. Pass resolveLinkedWorkItems to resolve the items this plan delivered in the same call, so they stop counting as open. Pass recordChanges to say what the work changed in the asset record; the result lists resolved items with no record decision in unrecordedWorkItems.',
      { id: z.string(), resolveLinkedWorkItems: resolveLinkedSchema, ...recordChangesSchema },
      async ({ id, resolveLinkedWorkItems, ...record }, extra) => {
        await requireWriteTo(extra, { codePlanId: id })
        if (!(await getCodePlan(id, uid(extra)))) return json({ error: 'Plan not found or not accessible' })
        const result = await completePlan(id, { resolveLinkedWorkItems: resolveLinkedWorkItems || undefined, ...record }, { id: uid(extra), kind: 'agent' })
        if (!result) return json({ error: 'Plan not found' })
        const { plan, ...closeOut } = result
        const { notifyPlanCompleted } = await import('@/lib/integrations/writeback')
        const commentsPosted = await notifyPlanCompleted(id)
        return json({ ...plan, commentsPosted, ...closeOutResult(closeOut) })
      },
    )

    tool(
      'cancel_plan',
      'Cancel a draft or active code plan that will not be delivered. It keeps its tasks, links and history, unlike delete_code_plan, and activate_plan brings it back. Linked work items are left as they are: the result lists the open ones, to set back to open, link to another plan, or close. Ask the person first, and record why with add_comment on the plan. Not for a finished plan (complete_plan).',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { codePlanId: id })
        const userId = uid(extra)
        const plan = await getCodePlan(id, userId)
        if (!plan) return json({ error: 'Plan not found or not accessible' })
        if (plan.status === 'completed') return json({ error: 'This plan is completed, so its delivery is on record. It can\'t be cancelled.' })
        if (plan.releaseId && (await getRelease(plan.releaseId, userId))?.status === 'shipped') return json({ error: 'This plan is in a shipped release. Complete it with complete_plan, or detach it first if it was not delivered.' })
        const cancelled = plan.status === 'cancelled' ? plan : await updateCodePlan(id, { status: 'cancelled' }, { id: userId, kind: 'agent' })
        const openLinkedWorkItems = (await getWorkItems(userId, { planId: id }))
          .filter((i) => (OPEN_WORK_ITEM_STATUSES as readonly string[]).includes(i.status))
          .map((i) => ({ id: i.id, title: i.title, status: i.status, otherPlans: i.linkedPlans.filter((p) => p.id !== id) }))
        return json({ id, title: cancelled!.title, status: 'cancelled', openLinkedWorkItems })
      },
    )

    tool(
      'delete_code_plan',
      'Permanently delete a code plan, including its own tasks and target-asset/PR tracking. Linked work items are unlinked, not deleted, and keep their tasks. Returns what was affected. Cannot be undone; only the plan creator, or an org owner/admin, may delete it.',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { codePlanId: id })
        const userId = uid(extra)
        const plan = await getCodePlan(id, userId)
        if (!plan) return json({ error: 'Plan not found or not accessible' })
        if (!(await canDeleteCodePlan(userId, id))) {
          return json({ error: "Only the plan's creator, or an org owner/admin, can delete it." })
        }
        const linkedWorkItems = await getWorkItems(userId, { planId: id })
        const deleted = await deleteCodePlan(id, userId)
        if (!deleted) return json({ error: 'Plan not found' })
        return json({
          deleted: true,
          id,
          deletedTaskCount: plan.tasks.filter((t) => t.codePlanId === id).length,
          deletedTargetAssetCount: plan.planAssets.length,
          unlinkedWorkItemCount: linkedWorkItems.length,
        })
      },
    )

    tool(
      'add_plan_asset',
      'Add a target asset to an existing plan (creates its branch/PR row).',
      { codePlanId: z.string(), assetId: z.string() },
      async ({ codePlanId, assetId }, extra) => {
        await requireWriteTo(extra, { codePlanId }, { assetId })
        if (!(await getCodePlan(codePlanId, uid(extra)))) return json({ error: 'Plan not found or not accessible' })
        return json(await addPlanAsset(codePlanId, assetId, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'remove_plan_asset',
      'Remove a target asset from a plan.',
      { codePlanId: z.string(), assetId: z.string() },
      async ({ codePlanId, assetId }, extra) => {
        await requireWriteTo(extra, { codePlanId }, { assetId })
        return json((await removePlanAsset(codePlanId, assetId, { id: uid(extra), kind: 'agent' })) ?? { error: 'Not a target of this plan' })
      },
    )

    tool(
      'update_work_item',
      'Edit a work item (native fields only on mirrored items: asset, area, severity). externalKey attaches or replaces an outside-report reference; removeExternalRef: true removes it and its triage decision.',
      {
        ...externalRefSchema,
        removeExternalRef: z.boolean().optional(),
        id: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        type: z.enum(['feature', 'bug', 'enhancement', 'ux', 'tech_debt']).optional(),
        status: z.enum(['open', 'planned', 'in_progress', 'resolved', 'wont_do']).optional(),
        severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        assetId: z.string().nullable().optional(),
        area: z.string().nullable().optional(),
        ownerEmail: z.string().nullable().optional(),
        tags: z.array(z.string()).optional(),
      },
      async ({ id, ownerEmail, externalKey, externalUrl, externalState, removeExternalRef, ...data }, extra) => {
        await requireWriteTo(extra, { workItemId: id }, ...(data.assetId ? [{ assetId: data.assetId }] : []))
        if (data.status && AUTHOR_REFUSED_WORK_ITEM_STATUSES.has(data.status)) refuseAuthorMode('update_work_item', extra, `set a work item to ${data.status}`)
        const ownerId =
          ownerEmail === undefined ? undefined
          : ownerEmail === null ? null
          : await resolveAssigneeEmail(uid(extra), ownerEmail)
        const external = removeExternalRef ? null : externalKey ? { key: externalKey, url: externalUrl, state: externalState } : undefined
        return intake(async () => (await updateWorkItem(id, {
          ...data, ...(ownerId !== undefined ? { ownerId } : {}), ...(external !== undefined ? { external } : {}),
        }, { id: uid(extra), kind: 'agent' })) ?? { error: 'Work item not found' })
      },
    )

    tool(
      'unlink_work_item_from_plan',
      'Remove a work item ↔ plan link.',
      { workItemId: z.string(), codePlanId: z.string() },
      async ({ workItemId, codePlanId }, extra) => {
        await requireWriteTo(extra, { workItemId }, { codePlanId })
        return json((await unlinkWorkItemFromPlan(workItemId, codePlanId, { id: uid(extra), kind: 'agent' })) ?? { error: 'Link not found' })
      },
    )

    // ── Write tools ────────────────────────────────────────────────────────
    tool(
      'create_work_item',
      'File a work item (e.g. tech debt discovered while coding). Severity defaults to medium. An item can wait in the backlog without tasks; plan it as tasks (plan_work_item) before anyone works on it. For an outside report (a GitHub issue you can only read, a forum post, a support ticket) pass externalKey/externalUrl: the item is marked external and untriaged. To bring in many reports at once, use import_work_items.',
      {
        ...externalRefSchema,
        productId: z.string(),
        title: z.string(),
        description: z.string().default(''),
        type: z.enum(['feature', 'bug', 'enhancement', 'ux', 'tech_debt']),
        severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
        assetId: z.string().optional(),
        area: z.string().optional(),
        ownerEmail: z.string().optional(),
        tags: z.array(z.string()).default([]),
      },
      async ({ ownerEmail, externalKey, externalUrl, externalState, ...args }, extra) => {
        await requireWriteTo(extra, { productId: args.productId }, ...(args.assetId ? [{ assetId: args.assetId }] : []))
        const ownerId = ownerEmail ? await resolveAssigneeEmail(uid(extra), ownerEmail) : undefined
        const external = externalKey ? { key: externalKey, url: externalUrl, state: externalState } : undefined
        return intake(() => createWorkItem({ ...args, ownerId, external }, uid(extra), 'agent'))
      },
    )

    tool(
      'import_work_items',
      'Bring outside reports (GitHub issues you can only read, forum posts, emails, support tickets) into a product as external work items, up to 500 per call. Upserts by externalKey, unique per product, so re-running is safe: new keys become items, known keys only refresh upstream facts (state, labels, author, url) and never the title, team edits or an existing triage decision. Each item starts untriaged unless you pass triage, so skipped reports can be recorded as declined with a reason instead of being dropped. Returns created/updated/unchanged counts and the ids. For public GitHub repos, import_github_issues fetches them for you.',
      {
        productId: z.string(),
        items: z.array(z.object({
          externalKey: z.string().describe('Stable key, e.g. "antirez/ds4#805"'),
          externalUrl: z.string().url().optional(),
          title: z.string(),
          description: z.string().optional().describe('A short excerpt or agent summary; the full text stays at the source'),
          type: z.enum(['feature', 'bug', 'enhancement', 'ux', 'tech_debt']).optional().describe('Defaults to a guess from labels, else feature'),
          severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
          assetId: z.string().optional(),
          area: z.string().optional(),
          tags: z.array(z.string()).optional(),
          externalState: z.string().optional(),
          externalAuthor: z.string().optional(),
          externalCreatedAt: z.string().optional(),
          labels: z.array(z.string()).optional().describe('Upstream labels, kept as reported'),
          triage: z.object({ state: triageStateSchema, declineReason: declineReasonSchema.optional(), note: z.string().optional() }).optional(),
        })).min(1).max(500),
      },
      async ({ productId, items }, extra) => {
        await requireWriteTo(extra, { productId })
        return intake(() => importExternalWorkItems(productId, items.map((i) => ({
          key: i.externalKey, url: i.externalUrl, title: i.title, description: i.description, type: i.type, severity: i.severity,
          assetId: i.assetId, area: i.area, tags: i.tags, state: i.externalState, author: i.externalAuthor, createdAt: i.externalCreatedAt,
          labels: i.labels, triage: i.triage,
        })), { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'import_github_issues',
      'Import a public GitHub repository\'s issues as external, untriaged work items: read-only, no collaborator rights needed, nothing is ever written to GitHub. Keys are "owner/repo#n", so re-running only refreshes upstream state and labels (and adds new issues). Pull requests are skipped; descriptions are capped excerpts linking to the full issue. Then use list_work_items(origin: "external", triageState: "untriaged") and triage_work_item. Anonymous GitHub access allows 60 requests an hour; the server can set GITHUB_PUBLIC_TOKEN for more.',
      {
        productId: z.string(),
        repo: z.string().describe('owner/name or a github.com URL'),
        state: z.enum(['open', 'closed', 'all']).default('open'),
        since: z.string().optional().describe('ISO timestamp: only issues updated since then'),
        limit: z.number().int().min(1).max(1000).default(300),
        assetId: z.string().optional().describe('Assign every new item to this asset'),
      },
      async ({ productId, repo, state, since, limit, assetId }, extra) => {
        await requireWriteTo(extra, { productId }, ...(assetId ? [{ assetId }] : []))
        return intake(async () => {
          const { fetchPublicIssues } = await import('@/lib/integrations/github-public')
          const fetched = await fetchPublicIssues(repo, { state, since, limit })
          const result = await importExternalWorkItems(productId, fetched.items.map((i) => ({ ...i, assetId })), { id: uid(extra), kind: 'agent' })
          return { repo: fetched.repo, fetched: fetched.items.length, ...result, githubRateRemaining: fetched.rateRemaining }
        })
      },
    )

    tool(
      'triage_work_item',
      'Record the team\'s decision on an external work item: accepted (it is real work), needs_info, untriaged (undo), or declined. Declining needs a declineReason (already_shipped, question, question_answered, duplicate, out_of_scope, cannot_reproduce, show_and_tell, spam) and a note saying why, and sets status to wont_do; moving a declined item to another state reopens it. Never changes anything upstream.',
      { id: z.string(), state: triageStateSchema, declineReason: declineReasonSchema.optional(), note: z.string().optional() },
      async ({ id, ...input }, extra) => {
        await requireWriteTo(extra, { workItemId: id })
        if (input.state === 'declined') refuseAuthorMode('triage_work_item', extra, 'decline a work item')
        return intake(async () => (await triageWorkItem(id, input, { id: uid(extra), kind: 'agent' })) ?? { error: 'Work item not found' })
      },
    )

    tool(
      'update_work_item_status',
      'Set a native work item status. Before moving an item to in_progress, plan it as tasks (plan_work_item); starting its first task then moves it there for you. Mirrored items must be changed in their external tracker.',
      { id: z.string(), status: z.enum(['open', 'planned', 'in_progress', 'resolved', 'wont_do']) },
      async ({ id, status }, extra) => {
        await requireWriteTo(extra, { workItemId: id })
        if (AUTHOR_REFUSED_WORK_ITEM_STATUSES.has(status)) refuseAuthorMode('update_work_item_status', extra, `set a work item to ${status}`)
        const item = await updateWorkItemStatus(id, status, { id: uid(extra), kind: 'agent' })
        if (!item) return json({ error: 'Not found, or mirrored from an external tracker — change it there.' })
        return json({ ...item, ...(status === 'in_progress' ? await planningHint(id, uid(extra)) : {}) })
      },
    )

    tool(
      'delete_work_item',
      'Permanently delete a work item and its tasks — unlinks it from any plans and specs first. Returns how many tasks, plan links and spec links were removed. Cannot be undone; only the reporter/owner, or an org owner/admin, may delete it. Consider whether the item should be marked wont_do instead.',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { workItemId: id })
        const userId = uid(extra)
        const item = await getWorkItem(id, userId)
        if (!item) return json({ error: 'Work item not found or not accessible' })
        if (!(await canDeleteWorkItem(userId, id))) {
          return json({ error: 'Only the reporter/owner, or an org owner/admin, can delete this work item.' })
        }
        const { db } = await import('@/lib/db')
        const { workItemCodePlans, specLinks } = await import('@/lib/db/schema')
        const { eq, and } = await import('drizzle-orm')
        const [linkedPlans, linkedSpecs] = await Promise.all([
          db.select({ id: workItemCodePlans.id }).from(workItemCodePlans).where(eq(workItemCodePlans.workItemId, id)),
          db.select({ id: specLinks.id }).from(specLinks).where(and(eq(specLinks.targetType, 'work_item'), eq(specLinks.targetId, id))),
        ])
        const deleted = await deleteWorkItem(id, { id: userId, kind: 'agent' })
        if (!deleted) return json({ error: 'Work item not found' })
        return json({ deleted: true, id, deletedTaskCount: item.taskCount, unlinkedPlanCount: linkedPlans.length, unlinkedSpecCount: linkedSpecs.length })
      },
    )

    tool(
      'link_work_item_to_plan',
      'Link a work item to a code plan that delivers it (many-to-many). The item\'s tasks then show in the plan\'s task list and count toward its progress, so leave follow-ups the plan won\'t deliver unlinked. Plan the item as at least one task (plan_work_item) before work on it starts; the plan can\'t be activated until it is.',
      { workItemId: z.string(), codePlanId: z.string() },
      async ({ workItemId, codePlanId }, extra) => {
        await requireWriteTo(extra, { workItemId }, { codePlanId })
        const link = await linkWorkItemToPlan(workItemId, codePlanId, { id: uid(extra), kind: 'agent' })
        return json({ ...link, ...(await planningHint(workItemId, uid(extra))) })
      },
    )

    tool(
      'create_code_plan',
      'Create a draft code plan, optionally targeting assets and linking the work items it delivers. Before activating it, break each linked item into tasks with plan_work_item; use create_task with codePlanId for work that belongs to the plan itself (setup, installs, migrations).',
      {
        productId: z.string(),
        title: z.string(),
        description: z.string().default(''),
        type: z.enum(['refactor', 'feature', 'improvement', 'bugfix']),
        tags: z.array(z.string()).default([]),
        targetAssetIds: z.array(z.string()).default([]),
        deadline: z.string().optional(),
        ownerEmail: z.string().optional(),
        workItemIds: z.array(z.string()).default([]),
      },
      async ({ workItemIds, ownerEmail, ...data }, extra) => {
        await requireWriteTo(extra, { productId: data.productId }, ...data.targetAssetIds.map((assetId) => ({ assetId })), ...workItemIds.map((workItemId) => ({ workItemId })))
        const ownerId = ownerEmail ? await resolveAssigneeEmail(uid(extra), ownerEmail) : undefined
        const plan = await createCodePlan({ ...data, ownerId }, uid(extra), 'agent')
        for (const workItemId of workItemIds) await linkWorkItemToPlan(workItemId, plan.id, { id: uid(extra), kind: 'agent' })
        return json(plan)
      },
    )

    tool(
      'plan_work_item',
      'Break a work item into tasks: the technical steps to build it, in the order to do them. Do this before working on an item, with at least one task even when it is small. Read the code first so each task names a concrete change (a migration, an endpoint, a component, its tests) rather than restating the item. Works before the item is in any code plan; once it is linked to one, the tasks show there. A title the item already has keeps that task, and new tasks go after the one listed before them, so it is safe to call again with a longer list. Returns all the item\'s tasks in order.',
      {
        workItemId: z.string(),
        tasks: z.array(z.object({
          title: z.string().min(1),
          description: z.string().default('').describe('What to change and where: files, functions, schema, tests'),
          priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
          assetId: z.string().optional(),
          assigneeEmail: z.string().optional(),
          estimatedEffort: z.number().optional().describe('Hours'),
          tags: z.array(z.string()).default([]),
        })).min(1).max(100),
      },
      async ({ workItemId, tasks }, extra) => {
        await requireWriteTo(extra, { workItemId }, ...tasks.flatMap((t) => (t.assetId ? [{ assetId: t.assetId }] : [])))
        const planned = []
        for (const { assigneeEmail, ...task } of tasks) {
          planned.push({ ...task, assigneeId: assigneeEmail ? await resolveAssigneeEmail(uid(extra), assigneeEmail) : undefined })
        }
        await planWorkItem(workItemId, planned, { id: uid(extra), kind: 'agent' })
        return json({ workItemId, tasks: (await getTasks(uid(extra), { workItemId })).map(taskRow) })
      },
    )

    tool(
      'reorder_tasks',
      'Set the order of a work item\'s tasks, or of a code plan\'s own tasks. Give exactly one of workItemId and codePlanId, and the task ids in the order wanted; tasks left out follow in their current order. Returns every task id in the new order.',
      { workItemId: z.string().optional(), codePlanId: z.string().optional(), taskIds: z.array(z.string()).min(1) },
      async ({ taskIds, ...target }, extra) => {
        const owner = taskOwner(target)
        await requireWriteTo(extra, owner)
        return json({ ...owner, taskIds: await reorderTasks(owner, taskIds, { id: uid(extra), kind: 'agent' }) })
      },
    )

    tool(
      'create_task',
      'Add one task to a work item (a step of building it) or to a code plan (work that belongs to the plan itself, such as setup or a release step). Give exactly one of workItemId and codePlanId. It goes last unless afterTaskId says otherwise. To break a work item into several tasks, use plan_work_item. assigneeEmail must be a workspace member.',
      {
        workItemId: z.string().optional(),
        codePlanId: z.string().optional(),
        afterTaskId: z.string().nullable().optional().describe('Place it after this task of the same work item or plan; null for first'),
        title: z.string(),
        description: z.string().default(''),
        priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
        assetId: z.string().optional(),
        assigneeEmail: z.string().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        estimatedEffort: z.number().optional(),
        tags: z.array(z.string()).default([]),
      },
      async ({ assigneeEmail, ...args }, extra) => {
        await requireWriteTo(extra, taskOwner(args), ...(args.assetId ? [{ assetId: args.assetId }] : []))
        const assigneeId = assigneeEmail
          ? await resolveAssigneeEmail(uid(extra), assigneeEmail)
          : undefined
        return json(await createTask({ ...args, assigneeId }, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'update_task',
      'Edit a task: title/description/priority/effort/assignee (by email; null email unassigns). workItemId or codePlanId moves it to that work item or plan, at the end of its tasks. Mirrored tasks: only assignee, priority, effort, and asset are editable.',
      {
        id: z.string(),
        workItemId: z.string().optional(),
        codePlanId: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        assetId: z.string().optional(),
        assigneeEmail: z.string().nullable().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        estimatedEffort: z.number().optional(),
        actualEffort: z.number().optional(),
        percentComplete: z.number().int().min(0).max(100).optional(),
        tags: z.array(z.string()).optional(),
      },
      async ({ id, assigneeEmail, workItemId, codePlanId, ...data }, extra) => {
        const owner = workItemId || codePlanId ? taskOwner({ workItemId, codePlanId }) : null
        await requireWriteTo(extra, { taskId: id }, ...(owner ? [owner] : []))
        const assigneeId =
          assigneeEmail === undefined
            ? undefined
            : assigneeEmail === null
              ? null
              : await resolveAssigneeEmail(uid(extra), assigneeEmail)
        const actor = { id: uid(extra), kind: 'agent' as const }
        if (owner) await moveTask(id, owner, actor)
        const task = await updateTask(id, { ...data, ...(assigneeId !== undefined ? { assigneeId } : {}) }, actor)
        return json(task ?? { error: 'Task not found' })
      },
    )

    tool(
      'update_task_status',
      'Set a native task status. Starting a work item\'s task moves an open or planned item to in_progress; finishing the last one leaves resolving the item to you. Mirrored tasks must be changed in their external tracker.',
      { id: z.string(), status: z.enum(['not_started', 'in_progress', 'done']) },
      async ({ id, status }, extra) => {
        await requireWriteTo(extra, { taskId: id })
        const task = await updateTaskStatus(id, status, { id: uid(extra), kind: 'agent' })
        if (!task) return json({ error: 'Not found, or mirrored from an external tracker — change it there.' })
        const item = status === 'done' && task.workItemId ? await getWorkItem(task.workItemId, uid(extra)) : null
        const finished = item && item.completedTaskCount === item.taskCount && !['resolved', 'wont_do'].includes(item.status)
        return json({
          ...task,
          ...(finished ? { workItemHint: `Every task of "${item.title}" is done. If that covers it, resolve it: update_work_item_status, id ${item.id}.` } : {}),
        })
      },
    )

    tool(
      'delete_task',
      'Permanently delete a task from its work item or plan. Cannot be undone; only the assignee/creator, or an org owner/admin, may delete it.',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { taskId: id })
        const userId = uid(extra)
        if (!(await canDeleteTask(userId, id))) {
          return json({ error: 'Only the assignee/creator, or an org owner/admin, can delete this task.' })
        }
        const deleted = await deleteTask(id, { id: userId, kind: 'agent' })
        return json(deleted ?? { error: 'Task not found' })
      },
    )

    tool(
      'update_plan_asset',
      "Record delivery details on a plan's target asset: working branch, PR URL, PR status, notes.",
      {
        codePlanId: z.string(),
        assetId: z.string(),
        branch: z.string().optional(),
        prUrl: z.string().optional(),
        prStatus: z.enum(['none', 'draft', 'open', 'merged', 'closed']).optional(),
        notes: z.string().optional(),
      },
      async ({ codePlanId, assetId, ...data }, extra) => {
        await requireWriteTo(extra, { codePlanId }, { assetId })
        const row = await updatePlanAsset(codePlanId, assetId, data, { id: uid(extra), kind: 'agent' })
        return json(row ?? { error: 'Asset is not a target of this plan — add it in the plan first.' })
      },
    )

    // ── Releases & asset history ───────────────────────────────────────────

    tool(
      'list_releases',
      'List releases (delivery groupings above code plans) with asset/version stamps, plan counts, and derived work-item counts.',
      {
        productId: z.string().optional(),
        status: z.enum(['planned', 'in_progress', 'shipped', 'abandoned']).optional(),
      },
      async (filters, extra) => json(await getReleases(uid(extra), filters)),
    )

    tool(
      'get_release',
      'Full detail for one release: asset version stamps, attached plans with progress, and the derived work-item rollup (the release notes).',
      { id: z.string() },
      async ({ id }, extra) => {
        const release = await getRelease(id, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        const { assetPrChips, ...rest } = release
        return json({ ...rest, assetPrChips: Object.fromEntries(assetPrChips) })
      },
    )

    tool(
      'create_release',
      'Create a release for a product. Attach plans with attach_plan_to_release, then stamp asset versions with set_release_asset.',
      {
        productId: z.string(),
        name: z.string(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
      },
      async ({ productId, ...data }, extra) => {
        await requireWriteTo(extra, { productId })
        const userId = uid(extra)
        await assertProductAccess(userId, productId)
        return json(await createRelease({ productId, ...data }, userId, 'agent'))
      },
    )

    tool(
      'update_release',
      'Update a release name/description/tags, or move it between planned and in_progress. Shipped releases are read-only (reopen in the UI to correct). Use ship_release to ship.',
      {
        id: z.string(),
        name: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        status: z.enum(['planned', 'in_progress', 'abandoned']).optional(),
      },
      async ({ id, ...data }, extra) => {
        await requireWriteTo(extra, { releaseId: id })
        const release = await getRelease(id, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        if (release.status === 'shipped') {
          return json({ error: 'Shipped releases are read-only — the record must stay trustworthy.' })
        }
        return json(await updateRelease(id, data, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'ship_release',
      'Mark a release shipped, recording it in each stamped asset’s history. Warns about assets without a version stamp. Shipping does NOT resolve work items by default: the result lists the ones linked to the release’s plans that are still open in openLinkedWorkItems. Pass resolveLinkedWorkItems to resolve the items this release delivered in the same call, so they stop counting as open. Pass recordChanges to say what the work changed in the asset record; the result lists resolved items with no record decision in unrecordedWorkItems.',
      { id: z.string(), resolveLinkedWorkItems: resolveLinkedSchema, ...recordChangesSchema },
      async ({ id, resolveLinkedWorkItems, ...record }, extra) => {
        await requireWriteTo(extra, { releaseId: id })
        const release = await getRelease(id, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        const unversioned = release.assets.filter((a) => !a.version).map((a) => a.assetName)
        const result = await shipRelease(id, { resolveLinkedWorkItems: resolveLinkedWorkItems || undefined, ...record }, { id: uid(extra), kind: 'agent' })
        if (!result) return json({ error: 'Release not found' })
        const { release: shipped, ...closeOut } = result
        const unfinishedPlans = release.plans
          .filter((p) => p.status === 'draft' || p.status === 'active')
          .map((p) => ({ id: p.planId, title: p.title, status: p.status }))
        return json({
          release: shipped,
          ...(unversioned.length > 0
            ? { warning: `Shipped without version stamps on: ${unversioned.join(', ')}` }
            : {}),
          ...(unfinishedPlans.length > 0
            ? { unfinishedPlans, unfinishedPlansHint: 'These attached plans are not completed. Call complete_plan on each that this release delivered.' }
            : {}),
          ...closeOutResult(closeOut),
        })
      },
    )

    tool(
      'delete_release',
      'Permanently delete a release, including its per-asset version stamps. Attached plans are detached, not deleted. Returns what was affected. Cannot be undone; only the release creator, or an org owner/admin, may delete it.',
      { id: z.string() },
      async ({ id }, extra) => {
        await requireWriteTo(extra, { releaseId: id })
        const userId = uid(extra)
        const release = await getRelease(id, userId)
        if (!release) return json({ error: 'Release not found or not accessible' })
        if (!(await canDeleteRelease(userId, id))) {
          return json({ error: "Only the release's creator, or an org owner/admin, can delete it." })
        }
        const deleted = await deleteRelease(id, { id: userId, kind: 'agent' })
        if (!deleted) return json({ error: 'Release not found' })
        return json({ deleted: true, id, deletedAssetVersionCount: release.assets.length, detachedPlanCount: release.plans.length })
      },
    )

    tool(
      'attach_plan_to_release',
      'Attach a code plan to a release (a plan ships in at most one release). Its linked work items join the release’s derived rollup.',
      { codePlanId: z.string(), releaseId: z.string() },
      async ({ codePlanId, releaseId }, extra) => {
        await requireWriteTo(extra, { codePlanId }, { releaseId })
        const release = await getRelease(releaseId, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        const plan = await attachPlanToRelease(codePlanId, releaseId, { id: uid(extra), kind: 'agent' })
        return json(plan ?? { error: 'Plan not found' })
      },
    )

    tool(
      'detach_plan_from_release',
      'Detach a code plan from its release. The plan itself is untouched.',
      { codePlanId: z.string() },
      async ({ codePlanId }, extra) => {
        await requireWriteTo(extra, { codePlanId })
        const plan = await detachPlanFromRelease(codePlanId, { id: uid(extra), kind: 'agent' })
        return json(plan ?? { error: 'Plan not found' })
      },
    )

    tool(
      'set_release_asset',
      'Stamp an asset version on a release ("this release takes asset X to v1.2.0"), or update the stamp/notes. Upserts.',
      {
        releaseId: z.string(),
        assetId: z.string(),
        version: z.string().optional(),
        notes: z.string().optional(),
      },
      async ({ releaseId, assetId, ...data }, extra) => {
        await requireWriteTo(extra, { releaseId }, { assetId })
        const release = await getRelease(releaseId, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        if (release.status === 'shipped') {
          return json({ error: 'Shipped releases are read-only — reopen in the UI to correct.' })
        }
        return json(await setReleaseAsset(releaseId, assetId, data, { id: uid(extra), kind: 'agent' }))
      },
    )

    tool(
      'remove_release_asset',
      'Take an asset off a release that has not shipped, with its version stamp and notes. The asset itself and the release\'s plans are untouched.',
      { releaseId: z.string(), assetId: z.string() },
      async ({ releaseId, assetId }, extra) => {
        await requireWriteTo(extra, { releaseId }, { assetId })
        const release = await getRelease(releaseId, uid(extra))
        if (!release) return json({ error: 'Release not found or not accessible' })
        if (release.status === 'shipped') return json({ error: 'Shipped releases are read-only — reopen in the UI to correct.' })
        const removed = await removeReleaseAsset(releaseId, assetId, { id: uid(extra), kind: 'agent' })
        return json(removed ? { removed: true, releaseId, assetId } : { error: 'That asset is not on this release' })
      },
    )

    tool(
      'get_asset_history',
      "An asset's timeline, newest first: releases that stamped versions on it, plans delivered to it (with branch/PR), work items resolved against it, tech-debt movement, and design notes. The asset's story — read this before making changes to understand how it evolved.",
      { assetId: z.string() },
      async ({ assetId }, extra) => {
        const history = await getAssetHistory(assetId, uid(extra))
        return json(history ?? { error: 'Asset not found or not accessible' })
      },
    )

    tool(
      'record_design_note',
      "Record a design note on an asset's history: what a change meant for its structure and why. After completing a plan, consider recording one note per significantly changed asset — one paragraph on what changed structurally. Anchor it to the plan (codePlanId) so the note carries lineage. An optional pattern block files a pattern decision on the asset's record (patternId, patternName, sourceUrl?, decision: adopted|rejected|considered, reason, specId?, specVersion?) — CodePlans keeps no pattern catalog, and the latest decision per patternId is what get_asset_record shows. To revise an associated spec, provide revisesSpecId and revisedSpecBody; this emits a separate cross-linked spec_updated event. Notes are attributed to this API key's user with an agent badge.",
      {
        assetId: z.string(),
        title: z.string(),
        body: z.string().optional(),
        revisesSpecId: z.string().optional(),
        revisedSpecBody: z.string().max(500_000).optional(),
        expectedSpecVersion: z.number().int().positive().optional(),
        releaseId: z.string().optional(),
        codePlanId: z.string().optional(),
        pattern: designNotePatternInput.optional().describe('A pattern decision filed with this note.'),
      },
      async ({ assetId, ...data }, extra) => {
        await requireWriteTo(extra, { assetId })
        const userId = uid(extra)
        const asset = await getAssetDetail(assetId, userId)
        if (!asset) return json({ error: 'Asset not found or not accessible' })
        return json(await createDesignNote({ assetId, ...data, authorKind: 'agent', authorId: userId }))
      },
    )

    tool(
      'get_asset_record',
      "An asset's living record of delivered reality: capabilities (what it does, shown in the app as Core features), known issues (open bugs/UX items), the debt register (open tech debt), and candidates (resolved feature work nobody has recorded, proposed or ruled out). Read this to learn what an asset actually does today — capabilities contain delivered or verified work. Each capability has deliveries, oldest first: the one that introduced it and any that improved it, each with its work item, plan, spec version and the plan's current release (check releaseStatus: it may not have shipped yet). pendingProposalCount is how many proposed changes wait for a person (list_record_proposals). activeSpecs is a separate intent section with currentVersion, deliveryState (not_started, in_flight or delivered, from the plans that create or revise the spec) and deliveredThroughVersion (the newest version delivered on this asset; null means no version was recorded, even when deliveryState is delivered). fields: \"compact\" keeps every active capability's text but only counts its deliveries and shows the latest, and lists removed ones by title; use it unless you need the full delivery history.",
      { assetId: z.string(), fields: z.enum(['compact', 'full']).default('full') },
      async ({ assetId, fields }, extra) => {
        const record = await getAssetRecord(assetId, uid(extra))
        if (!record) return json({ error: 'Asset not found or not accessible' })
        return json(fields === 'compact' ? compactRecord(record) : record)
      },
    )

    tool(
      'get_product_record',
      "What a whole product does today, asset by asset: the titles of each asset's core features, and where its record needs attention. check on a core feature is checked, never_checked or changed_since_check; checkedCommits are the commits those checks read. unrecordedCount is delivered work nobody has recorded, pendingProposalCount the changes waiting for a person. Use it to find assets whose record is empty or unchecked, and to see which asset already covers a behaviour. Read one asset's text with get_asset_record.",
      { productId: z.string() },
      async ({ productId }, extra) => json((await getProductRecord(productId, uid(extra))) ?? { error: 'Product not found or not accessible' }),
    )

    tool(
      'graduate_work_item',
      "Propose a resolved feature/enhancement work item as a new capability in its asset's record. Files a pending proposal; a person accepts it before the record changes. Prefer propose_record_changes, which can also improve a capability that already covers the work. Safe to repeat: an item already recorded or proposed is not filed again. sourceSpecId and sourceSpecVersion choose the spec version it delivered.",
      { workItemId: z.string(), sourceSpecId: z.string().optional(), sourceSpecVersion: z.number().int().positive().optional() },
      async ({ workItemId, sourceSpecId, sourceSpecVersion }, extra) => {
        await requireWriteTo(extra, { workItemId })
        const item = await getWorkItem(workItemId, uid(extra))
        if (!item) return json({ error: 'Work item not found or not accessible' })
        if (item.status !== 'resolved') return json({ error: 'Resolve the work item first. The record holds delivered work only.' })
        const [result] = await proposeRecordChanges(
          { productId: item.productId }, [{ kind: 'add', workItemIds: [workItemId], specId: sourceSpecId, specVersion: sourceSpecVersion }], agent(extra),
        )
        return json({ ...result, ...recordHint([result]) })
      },
    )

    tool(
      'propose_record_changes',
      "Propose changes to an asset's record (what it does today). Files pending proposals; nothing in the record changes until a person accepts. Read get_asset_record first and prefer improve over add. Kinds: add (new capability, from delivered workItemIds or, without any, from code: evidence.commit), improve (workItemIds made an existing capability better), update (its text is wrong), remove (the asset no longer does it), verify (read the code at evidence.commit and it is still true), no_change (workItemIds changed nothing about what the asset does). Results are per change: filed, already_pending, already_rejected (with the reason; send it again only with evidence from a newer commit), already_recorded (an update or remove also gets this when the text was already checked at evidence.commit; if the check was wrong, send correctsCheck: true with evidence of what it missed; if a person asked for the change, send a summary and leave the commit out), or error.",
      {
        assetId: z.string(),
        codePlanId: z.string().optional().describe('The plan that delivered the work'),
        changes: z.array(recordChangeInput).min(1).max(50),
      },
      async ({ assetId, codePlanId, changes }, extra) => {
        await requireWriteTo(extra, { assetId }, ...(codePlanId ? [{ codePlanId }] : []))
        const results = await proposeRecordChanges({ assetId }, changes, agent(extra), { codePlanId })
        return json({ results, ...recordHint(results) })
      },
    )

    tool(
      'list_record_proposals',
      "Proposed changes to asset records, newest first: the change, the capability's current text, the work items, evidence, who proposed it and what was decided. Filter by asset (one of assetId or productId is required) and status (default pending).",
      { assetId: z.string().optional(), productId: z.string().optional(), status: z.enum([...RECORD_PROPOSAL_STATUSES, 'all']).default('pending') },
      async ({ assetId, productId, status }, extra) => {
        const userId = uid(extra)
        let assetIds: string[]
        if (assetId) {
          if (!(await getAssetDetail(assetId, userId))) return json({ error: 'Asset not found or not accessible' })
          assetIds = [assetId]
        } else if (productId) {
          await assertProductAccess(userId, productId)
          assetIds = (await getAssetOptions(userId)).filter((a) => a.productId === productId).map((a) => a.id)
        } else return json({ error: 'Pass assetId or productId' })
        return json({ proposals: await listRecordProposals(assetIds, status === 'all' ? undefined : status) })
      },
    )

    tool(
      'decide_record_proposals',
      "Record the person's decisions on proposed record changes. Only call this with decisions the person has explicitly stated about these proposals; never decide for them. accept writes the change to the record, with any edits they asked for; reject keeps the proposal with their reason so it isn't proposed again. If the capability changed after the proposal was filed, the result is `changed` with its current text: show it, ask again, then resend with its capabilityRevision. Results are per proposal and one failing doesn't undo the others. Stored and shown as recorded by an agent.",
      {
        decisions: z.array(z.object({
          proposalId: z.string(), decision: z.enum(['accept', 'reject']),
          edits: z.object(recordTextFields).optional().describe('Text the person changed while reviewing'),
          reason: z.string().trim().max(2000).optional().describe('Why it was rejected'),
          capabilityRevision: z.number().int().positive().optional().describe('The revision of the current text the person saw'),
        })).min(1).max(50),
        channel: z.string().max(40).optional().describe('How the decisions were given: voice, chat, cli or ide.'),
      },
      async ({ decisions, channel }, extra) => {
        requireWrite(extra)
        const known = new Map(await assetsOfProposals(decisions.map((d) => d.proposalId)))
        await requireWriteTo(extra, ...[...new Set(known.values())].map((assetId) => ({ assetId })))
        return json({ results: await decideRecordProposals(decisions, agent(extra), { channel }) })
      },
    )
  return names
}
