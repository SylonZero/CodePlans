import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { createIntegration, IntegrationScopeChangeError, updateIntegration } from '@/lib/db/mutations'
import { integrations, workItems } from '@/lib/db/schema'
import { syncConnection } from '@/lib/integrations/sync'
import { clearTables, F, runMigrations, seedFixtures } from '@/tests/helpers/db'

const site = 'https://example.atlassian.net'
const cloudId = '01234567-89ab-cdef-0123-456789abcdef'
const otherCloudId = 'abcdef01-2345-6789-abcd-ef0123456789'
const gateway = `https://api.atlassian.com/ex/jira/${cloudId}`
const otherGateway = `https://api.atlassian.com/ex/jira/${otherCloudId}`
const issue = {
  id: '71234',
  key: 'AP-24',
  fields: { summary: 'Older Jira work', updated: '2025-01-01T00:00:00Z' },
}

const authenticatedJson = (data: unknown) => Response.json(data, { headers: { 'X-AAccountId': 'jira-account' } })
const page = (issues: typeof issue[] = []) => authenticatedJson({ issues, isLast: true })
const reload = (id: string) => db.query.integrations.findFirst({ where: eq(integrations.id, id) })
const mirroredItems = (id: string) => db.select().from(workItems).where(eq(workItems.connectionId, id))
const connect = () => createIntegration({
  organizationId: F.org,
  provider: 'jira',
  name: 'Jira project',
  token: 'user@example.test:api-token',
  config: { repo: 'AP', baseUrl: site, productId: F.productShared },
})

function mockJira(search: (url: URL) => Response | Promise<Response> = () => page()) {
  const fetchMock = vi.fn(async (input: URL) => {
    const url = new URL(input)
    if (url.pathname === '/_edge/tenant_info') return Response.json({ cloudId })
    const project = /\/rest\/api\/3\/project\/([^/]+)$/.exec(url.pathname)?.[1]
    if (project) return authenticatedJson({ id: project === 'RT' ? '10002' : '10001' })
    if (url.pathname.endsWith('/rest/api/3/search/jql')) return search(url)
    throw new Error(`Unexpected Jira URL ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(async () => {
  vi.unstubAllGlobals()
  await clearTables()
})

describe('Jira sync checkpoint', () => {
  it('keeps the checkpoint unset when search falls back to anonymous and imports older issues on retry', async () => {
    const connection = await connect()
    mockJira(() => Response.json({ issues: [], isLast: true }))
    expect((await syncConnection(connection.id)).error).toMatch(/did not authenticate/i)
    expect(await reload(connection.id)).toMatchObject({ status: 'error', lastSyncAt: null })

    await updateIntegration(connection.id, { token: 'user@example.test:corrected-token' })
    const search = vi.fn<(url: URL) => Response>(() => page([issue]))
    mockJira(search)
    expect(await syncConnection(connection.id)).toMatchObject({ created: 1 })
    expect(search).toHaveBeenCalledWith(expect.any(URL))
    expect(search.mock.calls[0][0].searchParams.get('jql')).toBe('project = 10001 ORDER BY updated DESC')
    expect(await reload(connection.id)).toMatchObject({
      status: 'active',
      lastSyncAt: expect.any(Date),
      config: expect.objectContaining({ jiraSource: { cloudId, projectId: '10001' } }),
    })
    expect(await mirroredItems(connection.id)).toMatchObject([{ externalId: issue.id }])
  })

  it('advances the checkpoint for a verified empty project and keeps it on a later page failure', async () => {
    const connection = await connect()
    mockJira()
    expect(await syncConnection(connection.id)).toMatchObject({ created: 0 })
    const before = await reload(connection.id)
    expect(before?.lastSyncAt).toBeInstanceOf(Date)

    const search = vi.fn()
      .mockReturnValueOnce(authenticatedJson({ issues: [issue], isLast: false, nextPageToken: 'next' }))
      .mockReturnValueOnce(new Response('Try again later', { status: 429 }))
    mockJira(search)
    expect((await syncConnection(connection.id)).error).toContain('Jira API 429')
    expect(search.mock.calls[0][0].searchParams.get('jql')).toContain('AND updated >=')
    expect(search.mock.calls[1][0].searchParams.get('nextPageToken')).toBe('next')
    expect(await reload(connection.id)).toMatchObject({ status: 'error', lastSyncAt: before?.lastSyncAt })
    expect(await mirroredItems(connection.id)).toEqual([])
  })

  it('does not advance the checkpoint when imported records cannot be saved', async () => {
    const connection = await connect()
    mockJira()
    await syncConnection(connection.id)
    const before = await reload(connection.id)
    expect(before?.lastSyncAt).toBeInstanceOf(Date)

    const invalidIssue = { ...issue, id: '71235', fields: { ...issue.fields, summary: null } }
    mockJira(() => authenticatedJson({ issues: [issue, invalidIssue], isLast: true }))
    expect((await syncConnection(connection.id)).error).toBeTruthy()
    expect(await reload(connection.id)).toMatchObject({ status: 'error', lastSyncAt: before?.lastSyncAt })
    expect(await mirroredItems(connection.id)).toEqual([])
  })

  it('uses the checkpoint on legacy connections and records their source after a verified sync', async () => {
    const connection = await connect()
    await db.update(integrations).set({ lastSyncAt: new Date('2025-04-01T00:00:00Z') })
      .where(eq(integrations.id, connection.id))
    const search = vi.fn<(url: URL) => Response>(() => page())
    mockJira(search)
    await syncConnection(connection.id)
    expect(search.mock.calls[0][0].searchParams.get('jql')).toContain('AND updated >= "2025-04-01 00:00"')
    expect((await reload(connection.id))?.config).toMatchObject({ jiraSource: { cloudId, projectId: '10001' } })
  })

  it('keeps the checkpoint on credential, project key, and equivalent API URL edits', async () => {
    const connection = await connect()
    const fetchMock = mockJira(() => page([issue]))
    expect(await syncConnection(connection.id)).toMatchObject({ created: 1 })
    const before = await reload(connection.id)
    fetchMock.mockClear()

    await updateIntegration(connection.id, {
      token: 'user@example.test:replacement-token',
      config: { repo: 'AP', baseUrl: site, productId: F.productShared },
    })
    expect(fetchMock).not.toHaveBeenCalled()
    await updateIntegration(connection.id, { config: { repo: 'RENAMED', baseUrl: gateway } })
    expect(await reload(connection.id)).toMatchObject({
      lastSyncAt: before?.lastSyncAt,
      lastReconciledAt: before?.lastReconciledAt,
      config: expect.objectContaining({ repo: 'RENAMED', baseUrl: gateway, jiraSource: { cloudId, projectId: '10001' } }),
    })
  })

  it.each([
    { label: 'project ID', baseUrl: site, repo: 'RT', target: { cloudId, projectId: '10002' } },
    { label: 'Cloud ID', baseUrl: otherGateway, repo: 'AP', target: { cloudId: otherCloudId, projectId: '10001' } },
  ])('resets the checkpoint on an allowed change of $label and performs a full sync', async ({ baseUrl, repo, target }) => {
    mockJira()
    const connection = await connect()
    await syncConnection(connection.id)
    expect((await reload(connection.id))?.lastSyncAt).toBeInstanceOf(Date)

    await updateIntegration(connection.id, { config: { repo, baseUrl } })
    expect(await reload(connection.id)).toMatchObject({
      lastSyncAt: null,
      lastReconciledAt: null,
      config: expect.objectContaining({ jiraSource: target }),
    })
    const search = vi.fn<(url: URL) => Response>(() => page())
    mockJira(search)
    expect((await syncConnection(connection.id)).error).toBeUndefined()
    expect(search.mock.calls[0][0].searchParams.get('jql')).toBe(`project = ${target.projectId} ORDER BY updated DESC`)
  })

  it('blocks a Jira scope change after items have been mirrored', async () => {
    mockJira(() => page([issue]))
    const connection = await connect()
    await syncConnection(connection.id)
    const before = await reload(connection.id)
    await expect(updateIntegration(connection.id, { config: { repo: 'RT' } }))
      .rejects.toBeInstanceOf(IntegrationScopeChangeError)
    expect(await reload(connection.id)).toMatchObject({ config: before?.config, lastSyncAt: before?.lastSyncAt })
    expect(await mirroredItems(connection.id)).toHaveLength(1)
  })

  it('prevents an in-flight sync from importing into a connection that moved to another source', async () => {
    const connection = await connect()
    const requested = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    mockJira(() => {
      requested.resolve()
      return response.promise
    })

    const sync = syncConnection(connection.id)
    await requested.promise
    try {
      await updateIntegration(connection.id, { config: { repo: 'RT' } })
    } finally {
      response.resolve(page([issue]))
    }
    expect((await sync).error).toMatch(/connection changed during sync/i)
    expect(await mirroredItems(connection.id)).toEqual([])
    expect(await reload(connection.id)).toMatchObject({
      lastSyncAt: null,
      config: expect.objectContaining({ jiraSource: { cloudId, projectId: '10002' } }),
    })
  })
})
