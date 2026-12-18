import { describe, expect, it } from 'vitest'
import { registerTools } from '@/lib/mcp/register-tools'
import { TOOL_SCOPES, isReviewKey, refuseForReviewScope, scopeOf } from '@/lib/mcp/tool-scopes'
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
    for (const name of ['mark_notifications_done', 'add_comment', 'resolve_comment', 'decide_review', 'approve_spec']) {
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
