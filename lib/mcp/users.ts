import { db } from '@/lib/db'
import { users, organizationMembers } from '@/lib/db/schema'
import { eq, and, inArray, isNotNull, sql } from 'drizzle-orm'

/**
 * Resolve an assignee email to a user id, requiring a shared (joined)
 * workspace with the caller so keys can't probe or assign across orgs.
 * Letter case doesn't matter: some addresses were stored with capitals.
 */
export async function resolveAssigneeEmail(callerUserId: string, email: string): Promise<string> {
  const wanted = email.trim()
  const matches = await db.select({ id: users.id, email: users.email }).from(users).where(sql`lower(${users.email}) = ${wanted.toLowerCase()}`)
  // Two accounts can differ only in capitals. The address as given comes first.
  matches.sort((a, b) => Number(b.email === wanted) - Number(a.email === wanted))
  if (matches.length) {
    const joined = await db
      .select({ userId: organizationMembers.userId, orgId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(and(inArray(organizationMembers.userId, [callerUserId, ...matches.map((m) => m.id)]), isNotNull(organizationMembers.joinedAt)))
    const mine = new Set(joined.filter((m) => m.userId === callerUserId).map((m) => m.orgId))
    const found = matches.find((u) => joined.some((m) => m.userId === u.id && mine.has(m.orgId)))
    if (found) return found.id
  }
  throw new Error(`No workspace member with email "${email}". list_product_people lists the addresses that can be assigned (assignable), and whoami gives your own.`)
}

/** The person a key belongs to. A key whose user is gone is refused like an invalid one. */
export async function getCaller(userId: string): Promise<{ id: string; email: string; name: string }> {
  const [user] = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, userId))
  if (!user) throw new Error('Unauthorized')
  return user
}
