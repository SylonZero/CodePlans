import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { AUTHOR_TOOLS, authorMayCall } from '@/lib/mcp/tool-scopes'
import { POST } from '@/app/api/mcp/[transport]/route'

// An author-scoped key on the full path: it creates and edits work, and is
// refused everything destructive or ratifying. These tests exercise the real
// handler and SDK, like review-scope.test.ts. Alice owns productShared, so her
// author key passes the product's own write checks.

async function request(body: unknown, token: string) {
  return POST(new NextRequest('http://localhost:3000/api/mcp/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  }))
}

async function rpc(method: string, params: unknown, token: string) {
  const response = await request({ jsonrpc: '2.0', id: 1, method, params }, token)
  expect(response.status).toBe(200)
  const body = await response.text()
  const message = response.headers.get('content-type')?.includes('text/event-stream')
    ? JSON.parse(body.split('\n').find((line) => line.startsWith('data: '))!.slice(6))
    : JSON.parse(body)
  expect(message.error).toBeUndefined()
  return message.result
}

async function call(name: string, args: unknown, token: string) {
  const result = await rpc('tools/call', { name, arguments: args }, token)
  return { isError: !!result.isError, text: result.content?.[0]?.text ?? '' }
}

async function callJson(name: string, args: unknown, token: string) {
  const { isError, text } = await call(name, args, token)
  expect(isError, `${name}: ${text.slice(0, 300)}`).toBe(false)
  const parsed = JSON.parse(text)
  expect(parsed?.error, `${name}: ${text.slice(0, 300)}`).toBeUndefined()
  return parsed
}

type JsonSchema = {
  type?: string | string[]; properties?: Record<string, JsonSchema>; required?: string[]
  items?: JsonSchema; enum?: unknown[]; minItems?: number; minLength?: number; format?: string
  anyOf?: JsonSchema[]; minimum?: number
}

/** The smallest arguments that pass a tool's input schema, so a call reaches the scope check. */
function minimalArgs(schema: JsonSchema): unknown {
  if (schema.enum) return schema.enum[0]
  if (schema.anyOf) return minimalArgs(schema.anyOf.find((s) => s.type !== 'null') ?? schema.anyOf[0])
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {}
      for (const key of schema.required ?? []) out[key] = minimalArgs(schema.properties![key])
      return out
    }
    case 'array': return Array.from({ length: schema.minItems ?? 0 }, () => minimalArgs(schema.items ?? {}))
    case 'string': return schema.format === 'uri' ? 'https://example.com' : 'x'.repeat(Math.max(schema.minLength ?? 1, 1))
    case 'number': case 'integer': return Math.max(schema.minimum ?? 1, 1)
    case 'boolean': return false
    default: return 'x'
  }
}

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(clearTables)

describe('an author-scoped key on the full path', () => {
  let author: string
  let bobWrite: string

  beforeEach(async () => {
    author = (await createApiKey(F.alice, 'author key', 'author')).plaintext
    bobWrite = (await createApiKey(F.bob, 'bob write', 'write')).plaintext
  })

  it('is refused on every tool outside its reach, with the tool named', async () => {
    const { tools } = await rpc('tools/list', {}, author) as { tools: { name: string; inputSchema: JsonSchema }[] }
    const refused = tools.filter((t) => !authorMayCall(t.name))
    expect(refused.length).toBeGreaterThan(25)
    for (const t of refused) {
      const { isError, text } = await call(t.name, minimalArgs(t.inputSchema), author)
      expect(isError, t.name).toBe(true)
      expect(text, t.name).toContain(`This API key is author-only: ${t.name} isn't available to it.`)
    }
  })

  it('can use every authoring tool', async () => {
    const used = new Set<string>()
    const run = async (name: string, args: unknown, token = author) => {
      used.add(name)
      return callJson(name, args, token)
    }

    // Specs
    const spec = await run('create_spec', { productId: F.productShared, title: 'Author spec', body: 'Body', specType: 'feature' })
    const revised = await run('update_spec', { id: spec.id, body: 'Body, revised', status: 'in_review' })
    expect(revised.version).toBe(2)
    await run('update_spec', { id: spec.id, body: '## Scope\n\nBody' })
    const section = await run('update_spec_section', { id: spec.id, slug: 'scope', text: '## Scope\n\nEdited', expectedVersion: 3 })
    expect(section.version).toBe(4)
    const link = await run('link_spec', { specId: spec.id, targetType: 'asset', targetId: F.assetApi })
    await run('unlink_spec', { specLinkId: link.id })

    // Assets
    const asset = await run('create_asset', { productId: F.productShared, name: 'Author asset', type: 'library' })
    await run('update_asset', { id: asset.id, description: 'Edited' })
    const edge = await run('add_asset_dependency', { sourceAssetId: asset.id, targetAssetId: F.assetDb })
    await run('remove_asset_dependency', { id: edge.id })

    // Plans and tasks
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Author plan', type: 'feature' })
    expect(plan.status).toBe('draft')
    await run('update_code_plan', { id: plan.id, description: 'Edited' })
    await run('add_plan_asset', { codePlanId: plan.id, assetId: F.assetApi })
    await run('update_plan_asset', { codePlanId: plan.id, assetId: F.assetApi, branch: 'feat/author' })
    await run('remove_plan_asset', { codePlanId: plan.id, assetId: F.assetApi })
    const task = await run('create_task', { codePlanId: plan.id, title: 'Author task' })
    await run('update_task', { id: task.id, priority: 'high' })
    const started = await run('update_task_status', { id: task.id, status: 'in_progress' })
    expect(started.status).toBe('in_progress')
    // Closing out its own work: a task marked done.
    const finished = await run('update_task_status', { id: task.id, status: 'done' })
    expect(finished.status).toBe('done')

    // Work items
    const item = await run('create_work_item', { productId: F.productShared, title: 'Author item', type: 'bug' })
    const planned = await run('plan_work_item', { workItemId: item.id, tasks: [{ title: 'First step' }, { title: 'Second step' }] })
    await run('reorder_tasks', { workItemId: item.id, taskIds: planned.tasks.map((t: { id: string }) => t.id).reverse() })
    await run('update_work_item', { id: item.id, severity: 'high', status: 'planned' })
    await run('update_work_item_status', { id: item.id, status: 'in_progress' })
    // Resolving a work item, by either tool.
    const resolved = await run('update_work_item_status', { id: item.id, status: 'resolved' })
    expect(resolved.status).toBe('resolved')
    const second = await run('create_work_item', { productId: F.productShared, title: 'Second item', type: 'bug' })
    const resolvedByEdit = await run('update_work_item', { id: second.id, status: 'resolved' })
    expect(resolvedByEdit.status).toBe('resolved')
    const external = await run('create_work_item', { productId: F.productShared, title: 'Outside report', type: 'bug', externalKey: 'forum:1' })
    await run('triage_work_item', { id: external.id, state: 'accepted' })
    await run('link_work_item_to_plan', { workItemId: item.id, codePlanId: plan.id })
    await run('unlink_work_item_from_plan', { workItemId: item.id, codePlanId: plan.id })

    // Asset history and reviews
    await run('record_design_note', { assetId: F.assetApi, title: 'Note', body: 'Why' })
    const delivered = await run('create_work_item', { productId: F.productShared, assetId: F.assetApi, title: 'Author feature', type: 'feature' })
    await run('update_work_item_status', { id: delivered.id, status: 'resolved' })
    const proposed = await run('propose_record_changes', { assetId: F.assetApi, changes: [{ kind: 'add', workItemIds: [delivered.id] }] })
    expect(proposed.results[0].outcome).toBe('filed')
    await run('request_review', { subjectType: 'spec', subjectId: spec.id, reviewerEmails: ['bob@test.local'] })

    // Discussion, on a spec bob asks alice to review.
    const bobsSpec = await callJson('create_spec', { productId: F.productShared, title: 'Bob spec', body: 'Body', specType: 'feature' }, bobWrite)
    const opened = await callJson('request_review', { subjectType: 'spec', subjectId: bobsSpec.id, reviewerEmails: ['alice@test.local'] }, bobWrite)
    const comment = await run('add_comment', { subjectType: 'spec', subjectId: bobsSpec.id, body: 'Needs a summary.' })
    await run('resolve_comment', { id: comment.id, resolved: true })
    await run('defer_review_item', { reviewId: opened.id, untilChanged: true })
    await run('undefer_review_item', { reviewId: opened.id })
    const notifications = (await callJson('list_notifications', {}, author)).notifications as { id: string }[]
    expect(notifications.length).toBeGreaterThan(0)
    await run('snooze_notifications', { ids: [notifications[0].id], until: new Date(Date.now() + 86_400_000).toISOString() })
    await run('mark_notifications_done', { ids: notifications.map((n) => n.id) })

    // Every tool in the authoring set was exercised above.
    expect([...used].sort()).toEqual([...AUTHOR_TOOLS].sort())
  })

  it('reads what a read key can read', async () => {
    const plan = await callJson('get_code_plan', { id: F.planActive }, author)
    expect(plan.id).toBe(F.planActive)
    const products = await callJson('list_products', {}, author)
    expect(Array.isArray(products)).toBe(true)
  })

  it('refuses the modes of authoring tools that activate, archive or dismiss work', async () => {
    const spec = await callJson('create_spec', { productId: F.productShared, title: 'Mode spec', body: 'Body', specType: 'feature' }, author)
    const item = await callJson('create_work_item', { productId: F.productShared, title: 'Mode item', type: 'bug' }, author)
    const external = await callJson('create_work_item', { productId: F.productShared, title: 'Outside', type: 'bug', externalKey: 'forum:2' }, author)
    const attempts: [string, unknown, string][] = [
      ['update_spec', { id: spec.id, status: 'active' }, "update_spec can't activate a spec"],
      ['update_spec', { id: spec.id, status: 'archived' }, "update_spec can't archive a spec"],
      ['update_work_item_status', { id: item.id, status: 'wont_do' }, "update_work_item_status can't set a work item to wont_do"],
      ['update_work_item', { id: item.id, status: 'wont_do' }, "update_work_item can't set a work item to wont_do"],
      ['triage_work_item', { id: external.id, state: 'declined', declineReason: 'spam', note: 'Spam' }, "triage_work_item can't decline a work item"],
    ]
    for (const [name, args, message] of attempts) {
      const { isError, text } = await call(name, args, author)
      expect(isError, name).toBe(true)
      expect(text).toContain(`This API key is author-only: ${message}`)
    }
    // Nothing changed.
    const after = await callJson('get_spec', { id: spec.id }, author)
    expect(after.status).toBe('draft')
    const items = (await callJson('list_work_items', { productId: F.productShared }, author)).items as { id: string, status: string, triageState: string | null }[]
    expect(items.find((i) => i.id === item.id)?.status).toBe('open')
    expect(items.find((i) => i.id === external.id)?.status).not.toBe('wont_do')

    // A write key still can.
    const dismissed = await callJson('update_work_item_status', { id: item.id, status: 'wont_do' }, bobWrite)
    expect(dismissed.status).toBe('wont_do')
  })

  it('comments within the review-key bounds', async () => {
    const onWorkItem = await call('add_comment', { subjectType: 'work_item', subjectId: 'any', body: 'Hi' }, author)
    expect(onWorkItem.isError).toBe(true)
    expect(onWorkItem.text).toContain('Author keys can comment on specs and code plans only.')

    const spec = await callJson('create_spec', { productId: F.productShared, title: 'Bounds spec', body: 'Body', specType: 'feature' }, author)
    const long = await call('add_comment', { subjectType: 'spec', subjectId: spec.id, body: 'x'.repeat(4001) }, author)
    expect(long.isError).toBe(true)
    expect(long.text).toContain('at most 4,000 characters')

    const bobs = await callJson('add_comment', { subjectType: 'spec', subjectId: spec.id, body: 'Bob thread' }, bobWrite)
    const refused = await call('resolve_comment', { id: bobs.id, resolved: true }, author)
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Author keys can resolve only threads they started')
  })

  it('never advertises deciding or ratifying', async () => {
    const spec = await callJson('create_spec', { productId: F.productShared, title: 'Masked spec', body: 'Body', specType: 'feature' }, bobWrite)
    await callJson('request_review', { subjectType: 'spec', subjectId: spec.id, reviewerEmails: ['alice@test.local'] }, bobWrite)

    const summary = await callJson('get_review', { subjectType: 'spec', subjectId: spec.id }, author)
    expect(summary.viewer.canDecide).toBe(false)
    expect(summary.viewer.canRatify).toBe(false)

    const queue = await callJson('get_review_queue', {}, author)
    const rows = 'items' in queue ? queue.items : queue.next
    const mine = rows.find((r: { subjectId: string }) => r.subjectId === spec.id)
    expect(mine).toBeTruthy()
    expect(mine.canDecide).toBe(false)
    expect(mine.canRatify).toBe(false)
    expect(mine.note).toContain('author-only')

    // The same row through a write key can be decided, so the mask is the key's doing.
    const writeQueue = await callJson('get_review_queue', {}, (await createApiKey(F.alice, 'alice write', 'write')).plaintext)
    const writeRows = 'items' in writeQueue ? writeQueue.items : writeQueue.next
    expect(writeRows.find((r: { subjectId: string }) => r.subjectId === spec.id).canDecide).toBe(true)
  })
})

describe('read and review keys alongside the author scope', () => {
  it('keeps a read key read-only and a review key review-only', async () => {
    const read = (await createApiKey(F.alice, 'read key', 'read')).plaintext
    const review = (await createApiKey(F.alice, 'review key', 'review')).plaintext
    const args = { productId: F.productShared, title: 'X', body: 'X', specType: 'feature' }

    const byRead = await call('create_spec', args, read)
    expect(byRead.isError).toBe(true)
    expect(byRead.text).toContain('read-only')

    const byReview = await call('create_spec', args, review)
    expect(byReview.isError).toBe(true)
    expect(byReview.text).toContain("This API key is review-only: create_spec isn't available to it.")
  })
})
