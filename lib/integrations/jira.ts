import type { Connector, ConnectorAuth, ExternalItem, ExternalScope, IntegrationConfig, JiraSource } from './types'

/**
 * Jira Cloud connector (REST v3). config.baseUrl = https://your-site.atlassian.net,
 * config.repo = project key (e.g. "ENG"). Auth token format: "email:api_token"
 * (basic auth pair in one secret).
 */

function headers(auth: ConnectorAuth) {
  return {
    Authorization: `Basic ${Buffer.from(auth.token).toString('base64')}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

function site(config: IntegrationConfig): string {
  return (config.baseUrl ?? '').replace(/\/$/, '')
}

const CLOUD_ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const cloudIdPattern = new RegExp(`^${CLOUD_ID}$`, 'i')
const gatewayPath = new RegExp(`^/ex/jira/(${CLOUD_ID})/?$`, 'i')

export function sameJiraSource(a: JiraSource, b: JiraSource): boolean {
  return a.cloudId === b.cloudId && a.projectId === b.projectId
}

async function resolveJiraCloudId(config: IntegrationConfig): Promise<string> {
  const url = new URL(site(config))
  if (url.origin === 'https://api.atlassian.com') {
    const cloudId = gatewayPath.exec(url.pathname)?.[1]
    if (cloudId) return cloudId.toLowerCase()
    throw new Error('Enter the Jira API URL in the form https://api.atlassian.com/ex/jira/<cloudId>.')
  }
  const response = await fetch(new URL('/_edge/tenant_info', url), { cache: 'no-store' })
  if (!response.ok) throw new Error(`Could not verify Jira site (HTTP ${response.status}). Check the Jira site URL.`)
  const { cloudId } = await response.json() as { cloudId?: unknown }
  if (typeof cloudId !== 'string' || !cloudIdPattern.test(cloudId)) {
    throw new Error('Could not verify the Jira Cloud ID. Check the Jira site URL.')
  }
  return cloudId.toLowerCase()
}

function requireJiraAuthentication(response: Response) {
  if (!response.headers.get('X-AAccountId')?.trim()) {
    throw new Error('Jira did not authenticate the request. Check the email and API token, and use the Atlassian API URL for scoped tokens.')
  }
}

export async function resolveJiraSource(auth: ConnectorAuth, config: IntegrationConfig): Promise<JiraSource> {
  const project = config.repo?.trim()
  if (!project) throw new Error('Enter a Jira project key or ID.')
  const base = site(config)
  const url = new URL(`${base}/rest/api/3/project/${encodeURIComponent(project)}`)
  const response = await fetch(url, { headers: headers(auth), cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`Could not verify access to the Jira project (HTTP ${response.status}). Check the project, credential, and Jira API URL.`)
  }
  requireJiraAuthentication(response)
  const { id } = await response.json() as { id?: unknown }
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('Jira did not return a valid project ID.')
  return { cloudId: await resolveJiraCloudId(config), projectId: id }
}

type JiraIssue = {
  id: string
  key: string
  fields: {
    summary: string
    description?: { content?: unknown[] } | string | null
    updated: string
    labels?: string[]
    status?: { name?: string; statusCategory?: { key?: string } }
    issuetype?: { name?: string }
    assignee?: { emailAddress?: string; displayName?: string } | null
  }
}

/** Flatten Atlassian Document Format to plain text (best effort). */
function adfToText(node: unknown): string {
  if (!node) return ''
  if (typeof node === 'string') return node
  const n = node as { type?: string; text?: string; content?: unknown[] }
  if (n.text) return n.text
  const inner = (n.content ?? []).map(adfToText).join(n.type === 'paragraph' ? '' : '\n')
  return n.type === 'paragraph' ? inner + '\n' : inner
}

export function mapJiraIssue(issue: JiraIssue, siteUrl: string): ExternalItem {
  const f = issue.fields
  // Prefer the language-neutral status category; fall back to the raw name.
  const category = f.status?.statusCategory?.key // new | indeterminate | done
  const state = category === 'new' ? 'open' : category === 'indeterminate' ? 'in_progress' : category === 'done' ? 'done' : (f.status?.name ?? 'open')
  const labels = [...(f.labels ?? [])]
  if (f.issuetype?.name) labels.push(f.issuetype.name.toLowerCase())
  return {
    externalId: issue.id,
    externalKey: issue.key,
    externalUrl: `${siteUrl}/browse/${issue.key}`,
    title: f.summary,
    description: typeof f.description === 'string' ? f.description : adfToText(f.description).trim(),
    state,
    labels,
    assigneeEmail: f.assignee?.emailAddress,
    assigneeName: f.assignee?.displayName,
    updatedAt: f.updated,
  }
}

async function searchIssues(auth: ConnectorAuth, config: IntegrationConfig, jql: string): Promise<ExternalItem[]> {
  const base = site(config)
  const items: ExternalItem[] = []
  const seenTokens = new Set<string>()
  let nextPageToken: string | undefined
  do {
    const url = new URL(`${base}/rest/api/3/search/jql`)
    url.searchParams.set('jql', jql)
    url.searchParams.set('maxResults', '100')
    url.searchParams.set('fields', 'summary,description,updated,labels,status,issuetype,assignee')
    if (nextPageToken) url.searchParams.set('nextPageToken', nextPageToken)
    const res = await fetch(url, { headers: headers(auth), cache: 'no-store' })
    if (!res.ok) throw new Error(`Jira API ${res.status}: ${(await res.text()).slice(0, 200)}`)
    requireJiraAuthentication(res)
    const data = (await res.json()) as { issues?: JiraIssue[]; nextPageToken?: string; isLast?: boolean }
    if (!Array.isArray(data.issues) || (data.isLast === false && !data.nextPageToken)) {
      throw new Error('Jira returned an incomplete issue search response.')
    }
    for (const issue of data.issues) items.push(mapJiraIssue(issue, base))
    nextPageToken = data.isLast ? undefined : data.nextPageToken
    if (nextPageToken) {
      if (seenTokens.has(nextPageToken)) throw new Error('Jira returned a repeated issue search page.')
      seenTokens.add(nextPageToken)
    }
  } while (nextPageToken)
  return items
}

function projectClause(config: IntegrationConfig): string {
  return config.jiraSource ? `project = ${config.jiraSource.projectId}` : `project = "${config.repo}"`
}

export const jiraConnector: Connector = {
  provider: 'jira',
  defaultStatusMap: {
    open: 'open',
    in_progress: 'in_progress',
    done: 'resolved',
  },

  async listItems(auth, config, since) {
    const updated = since ? ` AND updated >= "${since.toISOString().slice(0, 16).replace('T', ' ')}"` : ''
    return { items: await searchIssues(auth, config, `${projectClause(config)}${updated} ORDER BY updated DESC`) }
  },

  // Full id listing for the daily deleted-upstream check; moved issues leave the project.
  async listAllIds(auth, config) {
    const items = await searchIssues(auth, config, projectClause(config))
    return new Set(items.map((i) => i.externalId))
  },

  // Epic-like scope: Jira epics in the project.
  async listScopes(auth, config): Promise<ExternalScope[]> {
    const base = site(config)
    const items = await searchIssues(auth, config, `project = "${config.repo}" AND issuetype = Epic ORDER BY updated DESC`)
    return items.map((e) => ({ id: e.externalKey ?? e.externalId, title: e.title, state: e.state, url: `${base}/browse/${e.externalKey}` }))
  },

  async listScopeItems(auth, config, scopeId) {
    return searchIssues(auth, config, `parent = "${scopeId}" ORDER BY updated DESC`)
  },

  async postComment(auth, config, externalId, body) {
    const res = await fetch(`${site(config)}/rest/api/3/issue/${externalId}/comment`, {
      method: 'POST',
      headers: headers(auth),
      body: JSON.stringify({
        body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] },
      }),
    })
    if (!res.ok) throw new Error(`Jira comment failed: ${res.status}`)
  },
}
