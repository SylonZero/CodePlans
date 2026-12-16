import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { runMigrations, seedFixtures, clearTables, F } from '@/tests/helpers/db'
import { createApiKey } from '@/lib/mcp/auth'
import { TOOLSET_INSTRUCTIONS, VOICE_TOOLS } from '@/lib/mcp/toolsets'
import { registerTools } from '@/lib/mcp/register-tools'
import { POST as voicePost } from '@/app/api/mcp/voice/[transport]/route'
import { POST as fullPost } from '@/app/api/mcp/[transport]/route'

async function request(post: typeof voicePost, url: string, body: unknown, token?: string) {
  return post(new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  }))
}

async function rpc(post: typeof voicePost, url: string, method: string, params: unknown, token: string) {
  const response = await request(post, url, { jsonrpc: '2.0', id: 1, method, params }, token)
  expect(response.status).toBe(200)
  const body = await response.text()
  const message = response.headers.get('content-type')?.includes('text/event-stream')
    ? JSON.parse(body.split('\n').find((line) => line.startsWith('data: '))!.slice(6))
    : JSON.parse(body)
  expect(message.error).toBeUndefined()
  return message.result
}

const VOICE_URL = 'http://localhost:3000/api/mcp/voice/mcp'
const FULL_URL = 'http://localhost:3000/api/mcp/mcp'

beforeAll(runMigrations)
beforeEach(seedFixtures)
afterEach(clearTables)

describe('the voice toolset endpoint', () => {
  it('sends instructions tuned for a spoken review session', async () => {
    const key = await createApiKey(F.alice, 'voice test', 'read')
    const initialized = await rpc(voicePost, VOICE_URL, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'voice-assistant', version: '0.1.0' },
    }, key.plaintext)
    expect(initialized.instructions).toBe(TOOLSET_INSTRUCTIONS.voice)
    expect(initialized.instructions).toContain('get_review_queue')
    expect(initialized.instructions).toContain('has not stated in this session')
  })

  it('lists only the voice tools', async () => {
    const key = await createApiKey(F.alice, 'voice test', 'read')
    const catalog = await rpc(voicePost, VOICE_URL, 'tools/list', {}, key.plaintext)
    const names: string[] = catalog.tools.map((t: { name: string }) => t.name)
    for (const name of names) expect(VOICE_TOOLS).toContain(name)
    expect(names).toContain('get_review_queue')
    expect(names).toContain('decide_review')
    expect(names).toContain('add_comment')
    expect(names).not.toContain('create_spec')
    expect(names).not.toContain('delete_code_plan')
    expect(names).not.toContain('record_design_note')
  })

  it('serves a normal call through the voice path', async () => {
    const key = await createApiKey(F.alice, 'voice test', 'read')
    const work = await rpc(voicePost, VOICE_URL, 'tools/call', { name: 'get_my_work', arguments: {} }, key.plaintext)
    expect(work.isError).not.toBe(true)
    const parsed = JSON.parse(work.content[0].text)
    expect(parsed).toHaveProperty('needsYou')
  })
})

describe('the full toolset endpoint is unchanged', () => {
  it('still lists every tool, now with instructions', async () => {
    const key = await createApiKey(F.alice, 'full test', 'read')
    const initialized = await rpc(fullPost, FULL_URL, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'compatibility-test', version: '1.0.0' },
    }, key.plaintext)
    expect(initialized.instructions).toBe(TOOLSET_INSTRUCTIONS.full)
    const catalog = await rpc(fullPost, FULL_URL, 'tools/list', {}, key.plaintext)
    const names: string[] = catalog.tools.map((t: { name: string }) => t.name)
    // The same set the registration records: nothing filtered, nothing renamed.
    const registered = registerTools({ tool: () => undefined }, 'full')
    expect(names.sort()).toEqual(registered.sort())
    expect(names).toContain('create_spec')
  })
})
