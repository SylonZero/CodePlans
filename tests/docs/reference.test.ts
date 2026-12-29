// Reference docs that must keep up with the code: the MCP tool catalog, the
// database reference, and links between documents.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'fs'
import path from 'path'
import { TOOL_SCOPES } from '@/lib/mcp/tool-scopes'

const root = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const list = (dir: string, ext: string) => readdirSync(path.join(root, dir)).filter((f) => f.endsWith(ext)).map((f) => `${dir}/${f}`)

const guides = list('docs/guides', '.md')
const current = ['README.md', 'cli/README.md', 'docs/app-spec.md', 'docs/db-diagrams/database-schemas-current.md', ...guides, ...list('docs', '.html')]
const tools = Object.keys(TOOL_SCOPES)

describe('MCP tool catalog', () => {
  const guide = read('docs/guides/ai-agents.md')
  const catalog = guide.slice(guide.indexOf('## The tool catalog'), guide.indexOf('Guardrails are enforced'))
  const listed = [...catalog.matchAll(/`([a-z_]+)`/g)].map((m) => m[1])

  it('lists every tool once, and nothing else', () => {
    expect([...listed].sort()).toEqual([...tools].sort())
  })

  it.each(current)('%s gives the right number of tools, if it gives one', (file) => {
    const counts = [...read(file).matchAll(/\b(\d+)(?:[ _-]| MCP )tools?\b/g)].map((m) => Number(m[1]))
    expect(counts.filter((n) => n !== tools.length)).toEqual([])
  })
})

describe('database reference', () => {
  const page = read('docs/db-diagrams/database-schemas-current.md')

  it.each([['lib/db/schema.sqlite.ts', /sqliteTable\('(\w+)'/g], ['lib/db/schema.pg.ts', /pgTable\('(\w+)'/g]] as const)('covers every table in %s', (file, pattern) => {
    const tables = [...read(file).matchAll(pattern)].map((m) => m[1])
    expect(tables.length).toBeGreaterThan(30)
    const described = [...page.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1])
    expect([...described].sort()).toEqual([...tables].sort())
  })
})

describe('links', () => {
  /** GitHub's heading anchor. */
  const slug = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ /g, '-')
  const anchors = (file: string) => [...read(file).matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]))

  it.each(current.filter((f) => f.endsWith('.md')))('%s points to files and headings that exist', (file) => {
    const broken = [...read(file).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((href) => {
      if (/^(https?:|mailto:|\/)/.test(href)) return false
      const [target, hash] = href.split('#')
      const resolved = target ? path.posix.join(path.posix.dirname(file), target) : file
      if (!existsSync(path.join(root, resolved))) return true
      return Boolean(hash) && resolved.endsWith('.md') && !anchors(resolved).includes(hash)
    })
    expect(broken).toEqual([])
  })

  it('lists every guide on the docs site', () => {
    const site = read('docs/docs.html')
    expect(guides.filter((guide) => !site.includes(guide))).toEqual([])
  })
})
