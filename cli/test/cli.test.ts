import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { run, VERSION } from '../src/cli'
import { COMMANDS } from '../src/commands'
import { parseArg } from '../src/commands/write'
import { capture, fakeServer } from './helpers'

const env = { CODEPLANS_URL: 'https://cp.test', CODEPLANS_API_KEY: 'cpk_test' }
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

async function cli(argv: string[], handlers: Parameters<typeof fakeServer>[0] = {}, extraEnv: Record<string, string> = env) {
  const stdout = capture()
  const stderr = capture()
  const server = fakeServer(handlers)
  const code = await run(argv, COMMANDS, { env: extraEnv, stdout, stderr, fetch: server.fetch })
  return { code, out: stdout.text(), err: stderr.text(), calls: server.calls }
}

const products = () => [{ id: 'p1', name: 'Web', slug: 'web', assetCount: 2, activePlanCount: 1, workItemCount: 3 }]

describe('run', () => {
  it('prints help and the version', async () => {
    expect((await cli([])).out).toMatch(/Usage: codeplans <command>/)
    expect((await cli(['--version'])).out.trim()).toBe(VERSION)
    expect((await cli(['help', 'plan', 'create'])).out).toMatch(/codeplans plan create --product/)
    expect((await cli(['items', '--help'])).out).toMatch(/codeplans items/)
  })

  it('exits 2 on usage mistakes', async () => {
    expect((await cli(['bogus'])).code).toBe(2)
    expect((await cli(['products', '--nope'])).code).toBe(2)
    expect((await cli(['plan'])).code).toBe(2)
    expect((await cli(['item', 'status', 'i1', 'done'])).err).toMatch(/must be one of/)
  })

  it('exits 3 when not connected', async () => {
    const xdg = mkdtempSync(path.join(tmpdir(), 'codeplans-cli-'))
    dirs.push(xdg)
    const r = await cli(['products'], {}, { XDG_CONFIG_HOME: xdg })
    expect(r.code).toBe(3)
    expect(r.err).toMatch(/codeplans login/)
  })

  it('lists products as a table, or JSON with --json', async () => {
    const table = await cli(['products'], { list_products: products })
    expect(table.code).toBe(0)
    expect(table.out).toMatch(/^SLUG\s+NAME/)
    expect(table.out).toMatch(/web\s+Web/)
    const json = await cli(['products', '--json'], { list_products: products })
    expect(JSON.parse(json.out)).toEqual(products())
  })

  it('picks the two-word command and passes options through', async () => {
    const r = await cli(['plan', 'create', '--product', 'web', '--title', 'New thing', '--tag', 'cli', '--json'], {
      list_products: products,
      create_code_plan: (args) => ({ id: 'plan1', ...args }),
    })
    expect(r.code).toBe(0)
    expect(r.calls.at(-1)).toEqual({
      name: 'create_code_plan',
      args: { productId: 'p1', title: 'New thing', type: 'feature', description: '', tags: ['cli'], targetAssetIds: [], workItemIds: [] },
    })
  })

  it('adds a task to a plan or a work item, and plans an item in order', async () => {
    const handlers = {
      create_task: (args: Record<string, unknown>) => ({ id: 't1', ...args }),
      plan_work_item: () => ({ tasks: [{ id: 't1', title: 'Schema' }, { id: 't2', title: 'API and tests' }] }),
    }
    expect((await cli(['task', 'add', 'plan1', 'Install', 'redis'], handlers)).calls[0].args).toMatchObject({ codePlanId: 'plan1', title: 'Install redis' })
    const onItem = (await cli(['task', 'add', '--item', 'w1', 'Add', 'queue'], handlers)).calls[0].args
    expect(onItem).toMatchObject({ workItemId: 'w1', title: 'Add queue' })
    expect(onItem).not.toHaveProperty('codePlanId')
    expect((await cli(['task', 'add', 'plan1'], handlers)).code).toBe(2)

    const planned = await cli(['item', 'plan', 'w1', 'Schema', 'API and tests'], handlers)
    expect(planned.calls[0]).toEqual({ name: 'plan_work_item', args: { workItemId: 'w1', tasks: [{ title: 'Schema' }, { title: 'API and tests' }] } })
    expect(planned.out).toMatch(/has 2 tasks[\s\S]*1\. Schema[\s\S]*2\. API and tests/)
  })

  it('groups a plan\u2019s tasks by work item and shows one item with its tasks', async () => {
    const task = (id: string, title: string, workItemId: string | null) => ({ id, title, status: 'not_started', priority: 'medium', workItemId })
    const r = await cli(['plan', 'plan1'], {
      get_code_plan: () => ({
        id: 'plan1', title: 'Payouts', status: 'draft', type: 'feature',
        tasks: [task('t1', 'Provision queue', null), task('t2', 'Retry worker', 'w1')],
        linkedWorkItems: [
          { id: 'w1', title: 'Payouts are retried', type: 'feature', status: 'open' },
          { id: 'w2', title: 'Alert on failure', type: 'feature', status: 'open' },
          { id: 'w3', title: 'Old idea', type: 'feature', status: 'wont_do' },
        ],
      }),
    })
    const tasks = r.out.slice(r.out.indexOf('Tasks ('), r.out.indexOf('Work items'))
    expect(tasks).toMatch(/Provision queue[\s\S]*Payouts are retried[\s\S]*Retry worker[\s\S]*Alert on failure not planned yet/)
    expect(tasks).not.toContain('Old idea')

    const shown = await cli(['item', 'w1'], { get_work_item: () => ({ id: 'w1', title: 'Payouts are retried', status: 'open', type: 'feature', severity: 'high', tasks: [task('t2', 'Retry worker', 'w1')], linkedPlans: [{ id: 'plan1', title: 'Payouts', status: 'draft' }] }) })
    expect(shown.out).toMatch(/Tasks \(0\/1 done\)[\s\S]*Retry worker[\s\S]*Plans[\s\S]*Payouts/)
  })

  it('passes the activation override only when asked', async () => {
    const handlers = { activate_plan: (args: Record<string, unknown>) => (args.allowUnplannedWorkItems ? { id: 'plan1', title: 'P' } : { error: 'Not activated: "Export" has no tasks yet' }) }
    const refused = await cli(['plan', 'activate', 'plan1'], handlers)
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('no tasks yet')
    expect(refused.calls[0].args).toEqual({ id: 'plan1' })
    expect((await cli(['plan', 'activate', 'plan1', '--allow-unplanned'], handlers)).code).toBe(0)
  })

  it('turns a tool error into exit 1 on stderr', async () => {
    const r = await cli(['task', 'start', 't1'], { update_task_status: () => { throw new Error('This plan needs an approved review before work starts.') } })
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/approved review/)
  })

  it('calls any tool with call', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codeplans-cli-'))
    dirs.push(dir)
    const input = path.join(dir, 'args.json')
    writeFileSync(input, JSON.stringify({ productId: 'p1', limit: 1 }))
    const r = await cli(['call', 'list_work_items', '--input', input, '--arg', 'limit=5', '--arg', 'status=open'], { list_work_items: (args) => ({ args }) })
    expect(JSON.parse(r.out)).toEqual({ args: { productId: 'p1', limit: 5, status: 'open' } })
  })
})

describe('review', () => {
  const row = { key: 'review:r1', subjectType: 'spec', subjectId: 's1', title: 'Billing retries', product: 'Web', section: 'blocking', verb: 'Review', why: ['blocks activation'], effort: 'small', version: 3, reviewId: 'r1', bundleId: null, canDecide: true }

  it('shows the queue summary, and passes drill-down filters through', async () => {
    const summary = await cli(['review', 'queue'], {
      get_review_queue: () => ({ total: 1, sections: [{ section: 'blocking', label: 'Blocking', count: 1 }], next: [row], suggestedPass: [] }),
    })
    expect(summary.code).toBe(0)
    expect(summary.calls.at(-1)).toEqual({ name: 'get_review_queue', args: {} })
    expect(summary.out).toMatch(/Review queue \(1\)/)
    expect(summary.out).toMatch(/Billing retries\s+v3/)
    const page = await cli(['review', 'queue', '--section', 'blocking', '--type', 'spec', '--limit', '10'], {
      get_review_queue: () => ({ items: [row], total: 1, nextCursor: null }),
    })
    expect(page.calls.at(-1)).toEqual({ name: 'get_review_queue', args: { section: 'blocking', subjectType: 'spec', limit: 10 } })
    expect((await cli(['review', 'queue', '--section', 'later'])).code).toBe(2)
  })

  it('records a decision against the version reviewed', async () => {
    const r = await cli(['review', 'decide', 'r1', 'approved', '--version', '3', '--note', 'LGTM'], {
      decide_review: () => ({ reviewId: 'r1', state: 'approved', version: 3, approvedNow: true, canActivate: true, activationBlockedBy: [] }),
    })
    expect(r.code).toBe(0)
    expect(r.calls.at(-1)).toEqual({ name: 'decide_review', args: { reviewId: 'r1', decision: 'approved', expectedVersion: 3, note: 'LGTM' } })
    expect(r.out).toMatch(/review is approved/)
  })

  it('needs a version, and a note to ratify', async () => {
    expect((await cli(['review', 'decide', 'r1', 'approved'])).err).toMatch(/--version is required/)
    expect((await cli(['review', 'decide', 'r1', 'approved', '--version', '3', '--ratify'])).err).toMatch(/ratification-note/)
    expect((await cli(['review', 'decide', 'r1', 'lgtm', '--version', '3'])).code).toBe(2)
  })
})

describe('parseArg', () => {
  it('parses JSON values and keeps the rest as text', () => {
    expect(parseArg('limit=5')).toEqual(['limit', 5])
    expect(parseArg('tags=["a","b"]')).toEqual(['tags', ['a', 'b']])
    expect(parseArg('title=hello world')).toEqual(['title', 'hello world'])
    expect(parseArg('expr=a=b')).toEqual(['expr', 'a=b'])
    expect(() => parseArg('=x')).toThrow(/key=value/)
  })
})
