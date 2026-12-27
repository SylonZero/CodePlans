import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { TOOLSET_INSTRUCTIONS } from '@/lib/mcp/toolsets'
import { POST } from '@/app/api/mcp/[transport]/route'

// Planning a work item as tasks through the real MCP handler: before it is in a
// code plan, then on the plan that delivers it.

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

type Row = { id: string; title: string }
const titles = (rows: Row[]) => rows.map((t) => t.title)

describe('work item tasks over MCP', () => {
  let token: string
  let itemId: string
  const run = (name: string, args: unknown) => callJson(name, args, token)

  beforeAll(async () => { await runMigrations() })
  beforeEach(async () => {
    await seedFixtures()
    token = (await createApiKey(F.alice, 'write', 'write')).plaintext
    itemId = (await run('create_work_item', { productId: F.productShared, title: 'Export', type: 'feature' })).id
  })
  afterEach(async () => { await clearTables() })

  it('plans an item that is in no plan, reads it back, and reorders it', async () => {
    const planned = await run('plan_work_item', { workItemId: itemId, tasks: [{ title: 'Schema' }, { title: 'API' }, { title: 'UI' }] })
    expect(titles(planned.tasks)).toEqual(['Schema', 'API', 'UI'])
    const [schema, api, ui] = planned.tasks.map((t: Row) => t.id)

    expect(await run('reorder_tasks', { workItemId: itemId, taskIds: [ui, schema] })).toEqual({ workItemId: itemId, taskIds: [ui, schema, api] })
    await run('create_task', { workItemId: itemId, title: 'Prep', afterTaskId: null })
    const item = await run('get_work_item', { id: itemId })
    expect(titles(item.tasks)).toEqual(['Prep', 'UI', 'Schema', 'API'])
    expect(item).toMatchObject({ taskCount: 4, linkedPlans: [] })
    const [listed] = (await run('list_work_items', { productId: F.productShared })).items.filter((i: Row) => i.id === itemId)
    expect(listed).toMatchObject({ taskCount: 4, completedTaskCount: 0 })
  })

  it('shows the tasks on the plan after its own, and says what is unplanned', async () => {
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Plan', type: 'feature', workItemIds: [itemId] })
    await run('create_task', { codePlanId: plan.id, title: 'Install' })
    expect((await run('get_code_plan', { id: plan.id })).unplannedWorkItemCount).toBe(1)
    await run('plan_work_item', { workItemId: itemId, tasks: [{ title: 'Build' }] })
    const detail = await run('get_code_plan', { id: plan.id })
    expect(detail.unplannedWorkItemCount).toBe(0)
    expect(detail.tasks).toEqual([
      expect.objectContaining({ title: 'Install', codePlanId: plan.id, workItemId: null }),
      expect.objectContaining({ title: 'Build', codePlanId: null, workItemId: itemId, workItemTitle: 'Export' }),
    ])

    // A plan task that turns out to be a step of the item moves there.
    await run('update_task', { id: detail.tasks[0].id, workItemId: itemId })
    expect(titles((await run('get_work_item', { id: itemId })).tasks)).toEqual(['Build', 'Install'])
  })

  it('points out when the last task is done, and leaves the item to the agent', async () => {
    const { tasks } = await run('plan_work_item', { workItemId: itemId, tasks: [{ title: 'One' }, { title: 'Two' }] })
    expect((await run('update_task_status', { id: tasks[0].id, status: 'done' })).workItemHint).toBeUndefined()
    expect((await run('update_task_status', { id: tasks[1].id, status: 'done' })).workItemHint).toContain(itemId)
    expect((await run('get_work_item', { id: itemId })).status).toBe('in_progress')
    expect(await run('delete_work_item', { id: itemId })).toMatchObject({ deleted: true, deletedTaskCount: 2 })
  })

  it('refuses to activate a plan while an open linked item has no tasks', async () => {
    const closed = await run('create_work_item', { productId: F.productShared, title: 'Dropped', type: 'feature' })
    await run('update_work_item_status', { id: closed.id, status: 'wont_do' })
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Plan', type: 'feature', workItemIds: [itemId, closed.id] })
    await run('create_task', { codePlanId: plan.id, title: 'Install' })

    const refused = JSON.parse((await call('activate_plan', { id: plan.id }, token)).text)
    expect(refused.error).toContain('plan_work_item')
    expect(refused.unplannedWorkItems).toEqual([{ id: itemId, title: 'Export', type: 'feature', status: 'open' }])
    expect((await run('get_code_plan', { id: plan.id })).status).toBe('draft')

    await run('plan_work_item', { workItemId: itemId, tasks: [{ title: 'Build' }] })
    expect((await run('activate_plan', { id: plan.id })).status).toBe('active')

    // Already active: linking an unplanned item later does not turn a repeat call into an error.
    const late = await run('create_work_item', { productId: F.productShared, title: 'Late', type: 'bug' })
    await run('link_work_item_to_plan', { workItemId: late.id, codePlanId: plan.id })
    expect((await run('activate_plan', { id: plan.id })).status).toBe('active')
  })

  it('activates without a breakdown when told to, and with no linked items', async () => {
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Plan', type: 'feature', workItemIds: [itemId] })
    expect((await run('activate_plan', { id: plan.id, allowUnplannedWorkItems: true })).status).toBe('active')
    const empty = await run('create_code_plan', { productId: F.productShared, title: 'Chores', type: 'improvement' })
    expect((await run('activate_plan', { id: empty.id })).status).toBe('active')
  })

  it('asks for a breakdown when an unplanned item is linked or started', async () => {
    const plan = await run('create_code_plan', { productId: F.productShared, title: 'Plan', type: 'feature' })
    expect((await run('link_work_item_to_plan', { workItemId: itemId, codePlanId: plan.id })).planningHint).toContain(itemId)
    expect((await run('update_work_item_status', { id: itemId, status: 'planned' })).planningHint).toBeUndefined()
    expect((await run('update_work_item_status', { id: itemId, status: 'in_progress' })).planningHint).toContain('plan_work_item')
    await run('plan_work_item', { workItemId: itemId, tasks: [{ title: 'Build' }] })
    expect((await run('link_work_item_to_plan', { workItemId: itemId, codePlanId: plan.id })).planningHint).toBeUndefined()
  })

  it('teaches the flow in the modeling guide and the server instructions', async () => {
    const { planning } = await run('get_modeling_guide', {})
    expect(planning.rule).toContain('at least one task')
    expect(planning.flow.join(' ')).toMatch(/plan_work_item.*link_work_item_to_plan.*activate_plan.*update_task_status/)
    expect(TOOLSET_INSTRUCTIONS.full).toContain('plan_work_item')
    // The voice toolset cannot call it, so it is not told to.
    expect(TOOLSET_INSTRUCTIONS.voice).not.toContain('plan_work_item')
  })

  it('refuses a task with no owner or two', async () => {
    for (const owner of [{}, { workItemId: itemId, codePlanId: F.planActive }]) {
      const result = await call('create_task', { ...owner, title: 'Lost' }, token)
      expect(result.isError).toBe(true)
      expect(result.text).toContain('exactly one')
    }
  })

  it('does not plan an item the key’s owner cannot write to', async () => {
    const outsider = (await createApiKey(F.carol, 'carol', 'write')).plaintext
    const result = await call('plan_work_item', { workItemId: itemId, tasks: [{ title: 'Nope' }] }, outsider)
    expect(result.isError).toBe(true)
  })
})
