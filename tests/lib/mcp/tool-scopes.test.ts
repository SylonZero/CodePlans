import { describe, expect, it } from 'vitest'
import { registerTools } from '@/lib/mcp/register-tools'
import { AUTHOR_TOOLS, TOOL_SCOPES, authorMayCall, isAuthorKey, isReviewKey, refuseAuthorMode, refuseForAuthorScope, refuseForReviewScope, scopeOf } from '@/lib/mcp/tool-scopes'
import { VOICE_TOOLS } from '@/lib/mcp/toolsets'

/** A server that records registrations without running anything. */
function fakeServer() {
  const names: string[] = []
  const server = { tool: (name: string) => { names.push(name) } }
  return { names, server }
}

const reviewKey = { authInfo: { scopes: ['read', 'review'] } }
const writeKey = { authInfo: { scopes: ['read', 'write'] } }
const readKey = { authInfo: { scopes: ['read'] } }
const authorKey = { authInfo: { scopes: ['read', 'author'] } }

describe('the tool scope table', () => {
  it('covers every registered tool', () => {
    const { server } = fakeServer()
    const registered = registerTools(server, 'full')
    expect(registered.length).toBeGreaterThan(80)
    for (const name of registered) {
      expect(TOOL_SCOPES[name], `${name} is missing from TOOL_SCOPES`).toBeDefined()
    }
  })

  it('marks the review-sitting tools as review scope', () => {
    for (const name of ['mark_notifications_done', 'add_comment', 'resolve_comment', 'decide_review', 'approve_spec', 'defer_review_item', 'undefer_review_item']) {
      expect(TOOL_SCOPES[name]).toBe('review')
    }
  })

  it('keeps destructive and workflow tools write-only', () => {
    for (const name of ['delete_code_plan', 'delete_task', 'delete_work_item', 'archive_product', 'archive_asset', 'create_spec', 'request_review', 'record_design_note', 'ship_release', 'update_task_status']) {
      expect(TOOL_SCOPES[name]).toBe('write')
    }
  })

  it('defaults a tool that is not listed to write-only', () => {
    expect(scopeOf('a_tool_registered_tomorrow')).toBe('write')
    expect(() => refuseForReviewScope('a_tool_registered_tomorrow', reviewKey)).toThrow("review-only: a_tool_registered_tomorrow isn't available")
  })
})

describe('review-scope enforcement at registration', () => {
  it('refuses a review key outside its reach, with the tool named', () => {
    expect(() => refuseForReviewScope('create_spec', reviewKey)).toThrow("This API key is review-only: create_spec isn't available to it.")
    expect(() => refuseForReviewScope('delete_code_plan', reviewKey)).toThrow("isn't available to it")
    expect(() => refuseForReviewScope('request_review', reviewKey)).toThrow("isn't available to it")
  })

  it('lets a review key reach read and review tools', () => {
    expect(() => refuseForReviewScope('get_spec', reviewKey)).not.toThrow()
    expect(() => refuseForReviewScope('get_review_queue', reviewKey)).not.toThrow()
    expect(() => refuseForReviewScope('decide_review', reviewKey)).not.toThrow()
    expect(() => refuseForReviewScope('add_comment', reviewKey)).not.toThrow()
  })

  it('passes write and read keys through untouched', () => {
    for (const extra of [writeKey, readKey]) {
      expect(() => refuseForReviewScope('delete_code_plan', extra)).not.toThrow()
      expect(() => refuseForReviewScope('create_spec', extra)).not.toThrow()
    }
  })

  it('treats a key with both scopes as a write key', () => {
    expect(isReviewKey({ authInfo: { scopes: ['read', 'write', 'review'] } })).toBe(false)
    expect(isReviewKey(reviewKey)).toBe(true)
    expect(isReviewKey(writeKey)).toBe(false)
    expect(isReviewKey(readKey)).toBe(false)
  })
})

describe('the author scope', () => {
  // The boundary, spelled out: what an author key may call beyond read tools,
  // and what it never may.
  const allowed = [
    'add_comment', 'resolve_comment', 'mark_notifications_done', 'snooze_notifications', 'defer_review_item', 'undefer_review_item',
    'create_spec', 'update_spec', 'update_spec_section', 'link_spec', 'unlink_spec',
    'create_asset', 'update_asset', 'add_asset_dependency', 'remove_asset_dependency',
    'create_code_plan', 'update_code_plan', 'add_plan_asset', 'update_plan_asset', 'remove_plan_asset',
    'plan_work_item', 'create_task', 'reorder_tasks', 'update_task', 'update_task_status',
    'create_work_item', 'update_work_item', 'update_work_item_status', 'triage_work_item',
    'link_work_item_to_plan', 'unlink_work_item_from_plan',
    'record_design_note', 'propose_record_changes', 'request_review',
  ]
  const refused = [
    'decide_review', 'approve_spec', 'withdraw_review', 'add_reviewers', 'remove_reviewer',
    'delete_code_plan', 'delete_task', 'delete_work_item', 'delete_release',
    'archive_product', 'archive_asset', 'restore_product', 'restore_asset',
    'activate_plan', 'complete_plan', 'cancel_plan', 'supersede_spec', 'graduate_work_item', 'decide_record_proposals', 'move_asset',
    'import_work_items', 'import_github_issues', 'create_product', 'update_product',
    'assign_responsibility', 'remove_responsibility',
    'create_release', 'update_release', 'ship_release', 'attach_plan_to_release', 'detach_plan_from_release', 'set_release_asset', 'remove_release_asset',
  ]

  it('allows exactly the authoring set beyond read tools', () => {
    expect([...AUTHOR_TOOLS].sort()).toEqual([...allowed].sort())
    for (const name of allowed) expect(() => refuseForAuthorScope(name, authorKey), name).not.toThrow()
  })

  it('lists only real, non-read tools in the authoring set', () => {
    for (const name of AUTHOR_TOOLS) {
      expect(TOOL_SCOPES[name], `${name} is not in TOOL_SCOPES`).toBeDefined()
      expect(TOOL_SCOPES[name], `${name} is a read tool and needs no listing`).not.toBe('read')
    }
  })

  it('lets an author key reach every read tool', () => {
    for (const [name, scope] of Object.entries(TOOL_SCOPES)) {
      if (scope === 'read') expect(() => refuseForAuthorScope(name, authorKey), name).not.toThrow()
    }
  })

  it('refuses every other tool, with the tool named', () => {
    for (const name of refused) {
      expect(() => refuseForAuthorScope(name, authorKey), name).toThrow(`This API key is author-only: ${name} isn't available to it.`)
    }
    const others = Object.keys(TOOL_SCOPES).filter((name) => !authorMayCall(name))
    expect(others.sort()).toEqual([...refused].sort())
  })

  it('refuses a tool that is not listed (default-deny)', () => {
    expect(authorMayCall('a_tool_registered_tomorrow')).toBe(false)
    expect(() => refuseForAuthorScope('a_tool_registered_tomorrow', authorKey)).toThrow("author-only: a_tool_registered_tomorrow isn't available")
  })

  it('passes other keys through untouched', () => {
    for (const extra of [writeKey, readKey, reviewKey]) {
      expect(() => refuseForAuthorScope('delete_code_plan', extra)).not.toThrow()
      expect(() => refuseAuthorMode('update_spec', extra, 'activate a spec')).not.toThrow()
    }
    expect(() => refuseAuthorMode('update_spec', authorKey, 'activate a spec')).toThrow("This API key is author-only: update_spec can't activate a spec with it.")
  })

  it('treats a key with author and write as a write key, and keeps review keys apart', () => {
    expect(isAuthorKey(authorKey)).toBe(true)
    expect(isAuthorKey({ authInfo: { scopes: ['read', 'write', 'author'] } })).toBe(false)
    expect(isAuthorKey(reviewKey)).toBe(false)
    expect(isReviewKey(authorKey)).toBe(false)
    // A review key's reach is unchanged by the author scope.
    expect(() => refuseForReviewScope('create_spec', reviewKey)).toThrow('review-only')
    expect(() => refuseForReviewScope('create_spec', authorKey)).not.toThrow()
  })
})

describe('the voice toolset', () => {
  it('registers only tools from the declared set', () => {
    const { server } = fakeServer()
    const voice = registerTools(server, 'voice')
    expect(voice.length).toBeGreaterThan(5)
    for (const name of voice) expect(VOICE_TOOLS).toContain(name)
    expect(voice).not.toContain('create_spec')
    expect(voice).not.toContain('delete_code_plan')
    expect(voice).not.toContain('request_review')
  })

  it('registers every declared voice tool, with defer and undefer side by side', () => {
    const voice = registerTools(fakeServer().server, 'voice')
    expect(voice).toHaveLength(VOICE_TOOLS.length)
    expect(voice).toHaveLength(22)
    expect(voice).toContain('defer_review_item')
    expect(voice).toContain('undefer_review_item')
    expect(VOICE_TOOLS.indexOf('undefer_review_item')).toBe(VOICE_TOOLS.indexOf('defer_review_item') + 1)
  })

  it('offers a voice client every review-sitting tool', () => {
    const { server } = fakeServer()
    const voice = registerTools(server, 'voice')
    for (const [name, scope] of Object.entries(TOOL_SCOPES)) {
      if (scope === 'review') expect(voice).toContain(name)
    }
  })

  it('keeps the full toolset complete', () => {
    const full = registerTools(fakeServer().server, 'full')
    const voice = registerTools(fakeServer().server, 'voice')
    expect(full.length).toBeGreaterThan(voice.length)
    for (const name of voice) expect(full).toContain(name)
  })
})
