import { createHash, randomBytes } from 'crypto'
import { db } from '@/lib/db'
import { apiKeys } from '@/lib/db/schema'
import { eq, and, isNull } from 'drizzle-orm'

/**
 * Key scopes. `read` reads; `write` creates, edits and deletes; `review` is a
 * reviewer's sitting — read, decide on your reviews, comment, manage your own
 * notifications, and nothing else; `author` creates and edits specs, assets,
 * plans, tasks and work items but never deletes, archives, activates, ships,
 * decides or approves (lib/mcp/tool-scopes.ts). The scope column is
 * unconstrained text in both dialects, so adding `review` and `author` needs
 * no migration.
 */
export type ApiKeyScope = 'read' | 'write' | 'review' | 'author'

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

/** Mint a key. The plaintext is returned once and never stored. */
export async function createApiKey(userId: string, name: string, scope: ApiKeyScope) {
  const plaintext = `cpk_${randomBytes(24).toString('hex')}`
  const [row] = await db
    .insert(apiKeys)
    .values({
      userId,
      name,
      scope,
      keyHash: hashKey(plaintext),
      keyPrefix: plaintext.slice(0, 12),
    })
    .returning()
  return { plaintext, id: row.id, keyPrefix: row.keyPrefix }
}

export async function listApiKeys(userId: string) {
  const rows = await db.query.apiKeys.findMany({ where: eq(apiKeys.userId, userId) })
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    keyPrefix: r.keyPrefix,
    scope: r.scope,
    revoked: r.revokedAt != null,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }))
}

export async function revokeApiKey(id: string, userId: string) {
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)))
    .returning({ id: apiKeys.id })
  return row ?? null
}

/** Revoke every active MCP key for a user (e.g. when removed from the workspace). */
export async function revokeAllApiKeysForUser(userId: string): Promise<number> {
  const rows = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id })
  return rows.length
}

export type VerifiedApiKey = { userId: string; scope: ApiKeyScope; keyId: string; keyName: string; keyPrefix: string }

/**
 * Resolve a bearer key to its acting user, or null. Bumps lastUsedAt. The
 * key's id, name and prefix come along so writes can record which key
 * carried them (never the key itself).
 */
export async function verifyApiKey(
  plaintext: string | null | undefined,
): Promise<VerifiedApiKey | null> {
  if (!plaintext?.startsWith('cpk_')) return null
  const row = await db.query.apiKeys.findFirst({
    where: and(eq(apiKeys.keyHash, hashKey(plaintext)), isNull(apiKeys.revokedAt)),
  })
  if (!row) return null
  // Fire-and-forget freshness marker; never blocks or fails the request.
  db.update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, row.id))
    .then(undefined, () => {})
  return { userId: row.userId, scope: row.scope as ApiKeyScope, keyId: row.id, keyName: row.name, keyPrefix: row.keyPrefix }
}
