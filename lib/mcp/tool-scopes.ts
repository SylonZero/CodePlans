/**
 * What each registered tool needs from the key's scope.
 *
 * - `read`: the tool changes nothing; any key may call it.
 * - `review`: the tool acts for a reviewer sitting — decisions, comments,
 *   personal notification state. Review-scoped keys may call it.
 * - `write`: the tool creates, edits, moves or deletes work. Write keys only,
 *   unless the tool is also in AUTHOR_TOOLS below.
 *
 * This table is the source of truth for what a review-scoped key can do. A
 * test asserts every registered tool appears in it, so a new tool that isn't
 * listed defaults to write-only and never leaks to a review key.
 *
 * Key scopes, from this table:
 *
 * - read key: `read` tools.
 * - review key: `read` and `review` tools.
 * - author key: `read` tools, plus the `review` and `write` tools listed in
 *   AUTHOR_TOOLS.
 * - write key: everything.
 */
export type ToolScope = 'read' | 'review' | 'write'

export type ToolExtra = { authInfo?: { scopes?: string[]; extra?: Record<string, unknown> } }

export const TOOL_SCOPES: Record<string, ToolScope> = {
  create_spec: 'write',
  update_spec: 'write',
  update_spec_section: 'write',
  supersede_spec: 'write',
  link_spec: 'write',
  unlink_spec: 'write',
  get_spec: 'read',
  list_spec_revisions: 'read',
  get_spec_revision: 'read',
  get_spec_outline: 'read',
  get_spec_section: 'read',
  diff_spec: 'read',
  whoami: 'read',
  get_my_work: 'read',
  list_notifications: 'read',
  mark_notifications_done: 'review',
  snooze_notifications: 'review',
  defer_review_item: 'review',
  undefer_review_item: 'review',
  list_comments: 'read',
  add_comment: 'review',
  resolve_comment: 'review',
  request_review: 'write',
  get_review: 'read',
  list_reviews: 'read',
  get_review_queue: 'read',
  decide_review: 'review',
  approve_spec: 'review',
  withdraw_review: 'write',
  add_reviewers: 'write',
  remove_reviewer: 'write',
  list_specs: 'read',
  search: 'read',
  list_products: 'read',
  get_product: 'read',
  list_work_items: 'read',
  get_work_item: 'read',
  get_tech_debt_register: 'read',
  list_code_plans: 'read',
  get_code_plan: 'read',
  get_modeling_guide: 'read',
  create_product: 'write',
  update_product: 'write',
  archive_product: 'write',
  list_product_people: 'read',
  assign_responsibility: 'write',
  remove_responsibility: 'write',
  restore_product: 'write',
  create_asset: 'write',
  update_asset: 'write',
  move_asset: 'write',
  get_asset: 'read',
  archive_asset: 'write',
  restore_asset: 'write',
  add_asset_dependency: 'write',
  remove_asset_dependency: 'write',
  update_code_plan: 'write',
  activate_plan: 'write',
  complete_plan: 'write',
  cancel_plan: 'write',
  delete_code_plan: 'write',
  add_plan_asset: 'write',
  remove_plan_asset: 'write',
  update_work_item: 'write',
  unlink_work_item_from_plan: 'write',
  create_work_item: 'write',
  import_work_items: 'write',
  import_github_issues: 'write',
  triage_work_item: 'write',
  update_work_item_status: 'write',
  delete_work_item: 'write',
  link_work_item_to_plan: 'write',
  create_code_plan: 'write',
  plan_work_item: 'write',
  create_task: 'write',
  reorder_tasks: 'write',
  update_task: 'write',
  update_task_status: 'write',
  delete_task: 'write',
  update_plan_asset: 'write',
  list_releases: 'read',
  get_release: 'read',
  create_release: 'write',
  update_release: 'write',
  ship_release: 'write',
  delete_release: 'write',
  attach_plan_to_release: 'write',
  detach_plan_from_release: 'write',
  set_release_asset: 'write',
  remove_release_asset: 'write',
  get_asset_history: 'read',
  record_design_note: 'write',
  get_asset_record: 'read',
  get_product_record: 'read',
  graduate_work_item: 'write',
  propose_record_changes: 'write',
  list_record_proposals: 'read',
  decide_record_proposals: 'write',
}

/**
 * The tools an author-scoped key may call beyond every `read` tool: creating
 * and editing specs, assets, plans, tasks and work items, plus discussion and
 * the owner's own notification state. Default-deny: anything not listed here
 * (deciding or approving reviews, deleting, archiving, restoring, activating,
 * completing, cancelling, superseding, graduating, deciding record proposals, moving, importing, product setup,
 * responsibilities and every release tool) is refused, and so is any tool
 * registered tomorrow until someone adds it here on purpose.
 *
 * Some listed tools also have a mode an author key can't use (a spec status
 * of active or archived, a work item set to wont_do, declining a work item);
 * those are refused inside the tool with refuseAuthorMode. Marking a task done
 * and resolving a work item are allowed, so an assistant can close out its
 * own work.
 */
export const AUTHOR_TOOLS: ReadonlySet<string> = new Set([
  // Discussion and the owner's own notification state (review tools).
  'add_comment',
  'resolve_comment',
  'mark_notifications_done',
  'snooze_notifications',
  'defer_review_item',
  'undefer_review_item',
  // Specs
  'create_spec',
  'update_spec',
  'update_spec_section',
  'link_spec',
  'unlink_spec',
  // Assets
  'create_asset',
  'update_asset',
  'add_asset_dependency',
  'remove_asset_dependency',
  // Plans and tasks
  'create_code_plan',
  'update_code_plan',
  'add_plan_asset',
  'update_plan_asset',
  'remove_plan_asset',
  'plan_work_item',
  'create_task',
  'reorder_tasks',
  'update_task',
  'update_task_status',
  // Work items
  'create_work_item',
  'update_work_item',
  'update_work_item_status',
  'triage_work_item',
  'link_work_item_to_plan',
  'unlink_work_item_from_plan',
  // Asset history and reviews
  'record_design_note',
  'propose_record_changes',
  'request_review',
])

/** An unlisted tool is write-only, so a newly registered tool never reaches a review key by accident. */
export function scopeOf(tool: string): ToolScope {
  return TOOL_SCOPES[tool] ?? 'write'
}

/** A review-scoped key: a reviewer's sitting, never a full write key. */
export function isReviewKey(extra: ToolExtra): boolean {
  const scopes = extra.authInfo?.scopes ?? []
  return scopes.includes('review') && !scopes.includes('write')
}

/**
 * An author-scoped key: creates and edits work, never deletes, archives,
 * activates, ships, decides or approves. A key that also carries write is a
 * write key.
 */
export function isAuthorKey(extra: ToolExtra): boolean {
  const scopes = extra.authInfo?.scopes ?? []
  return scopes.includes('author') && !scopes.includes('write')
}

/** True when an author-scoped key may call the tool: every read tool, plus AUTHOR_TOOLS. */
export function authorMayCall(toolName: string): boolean {
  return scopeOf(toolName) === 'read' || AUTHOR_TOOLS.has(toolName)
}

/** Refuse an author-scoped key on a tool outside its reach. Other keys pass through. */
export function refuseForAuthorScope(toolName: string, extra: ToolExtra): void {
  if (!isAuthorKey(extra)) return
  if (authorMayCall(toolName)) return
  throw new Error(`This API key is author-only: ${toolName} isn't available to it.`)
}

/**
 * Refuse an author-scoped key on one mode of a tool it may otherwise call,
 * e.g. activating a spec through update_spec. `what` completes the sentence
 * "<tool> can't …".
 */
export function refuseAuthorMode(toolName: string, extra: ToolExtra, what: string): void {
  if (!isAuthorKey(extra)) return
  throw new Error(`This API key is author-only: ${toolName} can't ${what} with it. Use the app or a write key.`)
}

/**
 * Refuse a review-scoped key on a tool outside its reach. Write and read keys
 * pass through; a read key is refused by the tool's own scope check, with the
 * usual read-only message.
 */
export function refuseForReviewScope(toolName: string, extra: ToolExtra): void {
  if (!isReviewKey(extra)) return
  const scope = scopeOf(toolName)
  if (scope === 'review' || scope === 'read') return
  throw new Error(`This API key is review-only: ${toolName} isn't available to it.`)
}
