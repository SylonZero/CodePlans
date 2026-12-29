import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createIntegration } from '@/lib/db/mutations'
import { getIntegrations } from '@/lib/db/queries'
import { syncConnection } from '@/lib/integrations/sync'
import { githubConnector } from '@/lib/integrations/github'
import { gitlabConnector } from '@/lib/integrations/gitlab'
import { db } from '@/lib/db/index'
import { workItems, integrations } from '@/lib/db/schema.sqlite'

const d = db as any

type Entry = { n: number; at: number; pr?: boolean }
const START = Date.parse('2020-01-01T00:00:00Z')
/** One entry a minute, oldest first. */
const entries = (count: number, at = (n: number) => START + n * 60_000): Entry[] =>
  Array.from({ length: count }, (_, i) => ({ n: i + 1, at: at(i + 1) }))

/** A tracker that answers like GitHub and GitLab do: since is inclusive, oldest update first, 100 a page. */
function fakeTracker(all: Entry[], onRequest?: (request: number) => void) {
  let requests = 0
  const mock = vi.fn(async (input: string) => {
    onRequest?.(++requests)
    const url = new URL(input)
    const since = url.searchParams.get('since') ?? url.searchParams.get('updated_after')
    const page = Number(url.searchParams.get('page'))
    const rows = all
      .filter((e) => !since || e.at >= Date.parse(since))
      .sort((a, b) => a.at - b.at || a.n - b.n)
      .slice((page - 1) * 100, page * 100)
    const gitlab = url.pathname.startsWith('/api/v4')
    return new Response(JSON.stringify(rows.map((e) => ({
      ...(gitlab ? { iid: e.n, web_url: `https://gitlab.com/acme/app/-/issues/${e.n}`, description: '', state: 'opened' }
        : { number: e.n, html_url: `https://github.com/acme/app/issues/${e.n}`, body: '', state: 'open' }),
      title: `Issue ${e.n}`, labels: [], assignee: null,
      updated_at: new Date(e.at).toISOString(),
      ...(e.pr ? { pull_request: {} } : {}),
    }))))
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

/** Read until nothing is left, the way repeated syncs do. */
async function readAll(connector: typeof githubConnector) {
  const seen = new Set<string>()
  let since: Date | undefined
  for (let runs = 1; runs <= 20; runs++) {
    const { items, resumeFrom } = await connector.listItems({ token: 't' }, { repo: 'acme/app' }, since)
    for (const i of items) seen.add(i.externalId)
    if (!resumeFrom) return { seen, runs }
    since = resumeFrom
  }
  throw new Error('never finished')
}

afterEach(() => vi.unstubAllGlobals())

describe.each([['GitHub', githubConnector], ['GitLab', gitlabConnector]])('%s reads past its limit', (_name, connector) => {
  it('stops after 10 requests and says where to continue', async () => {
    const mock = fakeTracker(entries(2500))
    const { items, resumeFrom } = await connector.listItems({ token: 't' }, { repo: 'acme/app' })
    expect(mock).toHaveBeenCalledTimes(10)
    expect(items.length).toBeLessThanOrEqual(1000)
    expect(new Set(items.map((i) => i.externalId)).size).toBe(items.length)
    expect(resumeFrom).toEqual(new Date(items[items.length - 1].updatedAt))
  })

  it('reaches every issue over several runs', async () => {
    fakeTracker(entries(2500))
    const { seen, runs } = await readAll(connector)
    expect(seen.size).toBe(2500)
    expect(runs).toBe(3)
  })

  it('has nothing to continue when everything fits', async () => {
    fakeTracker(entries(250))
    const batch = await connector.listItems({ token: 't' }, { repo: 'acme/app' })
    expect(batch.items).toHaveLength(250)
    expect(batch.resumeFrom).toBeUndefined()
  })

  it('gets past thousands of entries that share one update time', async () => {
    // A bulk edit or a migration stamps everything at once.
    fakeTracker([...entries(1500, () => START), ...entries(50).map((e) => ({ ...e, n: e.n + 1500 }))])
    expect((await readAll(connector)).seen.size).toBe(1550)
  })

  it('does not lose an issue when another is edited during the read', async () => {
    const all = entries(500)
    fakeTracker(all, (request) => {
      if (request === 3) all[0].at = START + 1_000_000_000 // moves from the front to the end
    })
    expect((await readAll(connector)).seen.size).toBe(500)
  })
})

it('GitHub: continues from the last entry even when it is a pull request', async () => {
  fakeTracker(entries(1500).map((e) => ({ ...e, pr: e.n > 500 && e.n <= 1400 })))
  const first = await githubConnector.listItems({ token: 't' }, { repo: 'acme/app' })
  expect(first.items).toHaveLength(500)
  expect(first.resumeFrom!.getTime()).toBeGreaterThan(START + 900 * 60_000)
  expect((await readAll(githubConnector)).seen.size).toBe(600)
})

describe('syncConnection past the limit', () => {
  beforeAll(runMigrations)
  beforeEach(async () => {
    await seedFixtures()
    process.env.TEST_SYNC_TOKEN = 'test-token'
  })
  afterEach(async () => {
    await clearTables()
    delete process.env.TEST_SYNC_TOKEN
  })

  const connect = () => createIntegration({
    organizationId: F.org, provider: 'github', name: 'Big repo', authRef: 'TEST_SYNC_TOKEN',
    config: { repo: 'acme/app', productId: F.productShared },
  })
  const row = (id: string) => d.query.integrations.findFirst({ where: eq(integrations.id, id) })
  const mirrored = async (id: string) => (await d.select().from(workItems).where(eq(workItems.connectionId, id))).length
  const summary = async (id: string) => (await getIntegrations(F.org)).find((c) => c.id === id)

  it('imports everything over repeated syncs, then only looks for changes', async () => {
    const all = entries(1200)
    fakeTracker(all)
    const conn = await connect()
    const started = Date.now()

    const first = await syncConnection(conn.id)
    expect(first.error).toBeUndefined()
    expect(first.resumeFrom).toBeInstanceOf(Date)
    expect(await mirrored(conn.id)).toBe(first.created)
    expect(first.created).toBeLessThan(1200)
    const saved = await row(conn.id)
    expect(saved.syncResumeFrom).toEqual(first.resumeFrom)
    // "Last sync" is when it ran, not the age of the last issue read.
    expect(saved.lastSyncAt.getTime()).toBeGreaterThanOrEqual(started - 1000)
    expect((await summary(conn.id))?.hasMoreToSync).toBe(true)

    const second = await syncConnection(conn.id)
    expect(second.resumeFrom).toBeUndefined()
    expect(await mirrored(conn.id)).toBe(1200)
    expect((await row(conn.id)).syncResumeFrom).toBeNull()
    expect((await summary(conn.id))?.hasMoreToSync).toBe(false)

    all[0].at = Date.now() + 60_000
    expect(await syncConnection(conn.id)).toMatchObject({ created: 0, updated: 1, unchanged: 0 })
  }, 30_000)

  it('keeps its place when a later run fails', async () => {
    fakeTracker(entries(1200))
    const conn = await connect()
    const { resumeFrom } = await syncConnection(conn.id)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 502 })))
    expect((await syncConnection(conn.id)).error).toContain('502')
    expect((await row(conn.id)).syncResumeFrom).toEqual(resumeFrom)

    fakeTracker(entries(1200))
    await syncConnection(conn.id)
    expect(await mirrored(conn.id)).toBe(1200)
  }, 30_000)
})
