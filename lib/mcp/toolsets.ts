/**
 * Named toolsets: what a client *sees* registered. A key's scope
 * (lib/mcp/tool-scopes.ts) limits what it can *do*; the two are independent —
 * a review or author key on the full path still gets only the actions its
 * scope allows.
 */
export type Toolset = 'full' | 'voice'

/**
 * The voice toolset, for a small local model driving a spoken review session.
 * A tool listed here joins the voice set only once it is registered, so a tool
 * still being built can be listed ahead of shipping. defer_review_item ("not
 * now") and undefer_review_item ("actually, bring that back") travel together.
 */
export const VOICE_TOOLS: readonly string[] = [
  'list_products',
  'get_product',
  'get_asset',
  'get_my_work',
  'get_review_queue',
  'get_review',
  'get_spec',
  'get_spec_outline',
  'get_spec_section',
  'diff_spec',
  'get_code_plan',
  'list_comments',
  'add_comment',
  'resolve_comment',
  'decide_review',
  'approve_spec',
  'list_notifications',
  'mark_notifications_done',
  'snooze_notifications',
  'defer_review_item',
  'undefer_review_item',
  'search',
]

/** Server instructions sent on initialize, one per toolset. */
export const TOOLSET_INSTRUCTIONS: Record<Toolset, string> = {
  voice: [
    'You run a spoken review session for one person over their CodePlans work.',
    'Start a session with get_review_queue (no arguments) or get_my_work.',
    'Fetch a body (get_spec, get_code_plan) only for the item under review. Read a spec section by section with get_spec_outline and get_spec_section, and use diff_spec to say what changed since the person last approved it.',
    'Never record a decision or comment the person has not stated in this session.',
    'Always pass expectedVersion and channel: "voice" when deciding on a review, approving a spec or commenting.',
  ].join(' '),
  full: [
    'You act as this API key owner, on their CodePlans workspace.',
    'Start with get_my_work or get_review_queue. Prefer compact lists (list_work_items, list_specs, list_code_plans with fields compact, get_product_record for what a product does today) before fetching single records, and use search when you only have a name. whoami gives the owner\'s own email, for assigning work to them.',
    'Fetch bodies only for the item you are working on.',
    'Before working on a work item, plan it as ordered tasks, at least one, with plan_work_item; then update each task as you go.',
    'Record a decision only when the person has explicitly stated it, and pass expectedVersion when you do.',
  ].join(' '),
}
