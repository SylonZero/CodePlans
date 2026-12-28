'use server'

import { getSpec, linkSpec } from '@/lib/db/specs'
import { createdBy } from '@/lib/db/attribution'
import {
  isOrgOwner, isOrgAdmin, canDeleteCodePlan, canDeleteRelease, canDeleteWorkItem, canDeleteTask, canDeleteAsset, canDeleteProduct,
  assertCanWrite, canCreateProductIn, ForbiddenError, VIEW_ONLY_MESSAGE, type WriteTarget,
} from '@/lib/db/authz'
import { getTasks, getWorkItem } from '@/lib/db/queries'
import { taskOwner, type TaskOwner } from '@/lib/db/plan-tasks'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { authAdapter } from '@/lib/auth'
import { getEnterpriseHooks } from '@/lib/ee/registry'
import { MIN_PASSWORD_LENGTH } from '@/lib/auth/password-rules'
import { db } from '@/lib/db'
import { users, organizationMembers, organizations, emailVerificationTokens, integrations, products } from '@/lib/db/schema'
import { eq, and, gt } from 'drizzle-orm'
import { triageWorkItem, IntakeError } from '@/lib/db/intake'
import { completePlan, shipRelease, type CloseOutResult, type RecordCloseOut } from '@/lib/db/close-out'
import { assetsOfProposals, decideRecordProposals, listRecordProposals, recordDecidedChanges, type RecordDecision } from '@/lib/db/record-proposals'
import { recordChangeInput, recordTextFields, type RecordChange } from '@/lib/record-changes'
import { ReviewGateError } from '@/lib/db/workflow'
import type { DeclineReason, TriageState } from '@/lib/db/schema.sqlite'
import {
  updateIntegration,
  IntegrationScopeChangeError,
  createProduct,
  updateProduct,
  archiveProduct,
  restoreProduct,
  createAsset,
  updateAsset,
  archiveAsset,
  restoreAsset,
  setAssetOwners,
  createCodePlan,
  updateCodePlan,
  deleteCodePlan,
  createTask,
  updateTask,
  updateTaskStatus,
  deleteTask,
  moveTask,
  moveTaskAfter,
  addPlanAsset,
  removePlanAsset,
  updatePlanAsset,
  createWorkItem,
  updateWorkItem,
  updateWorkItemStatus,
  deleteWorkItem,
  linkWorkItemToPlan,
  unlinkWorkItemFromPlan,
  createAssetDependency,
  deleteAssetDependency,
  createIntegration,
  deleteIntegration,
  linkPlanToExternalScope,
  unlinkPlanFromExternalScope,
  createRelease,
  updateRelease,
  deleteRelease,
  attachPlanToRelease,
  detachPlanFromRelease,
  setReleaseAsset,
  removeReleaseAsset,
  createDesignNote,
  deleteDesignNote,
  updateCapability,
  removeCapability,
} from '@/lib/db/mutations'
import type { UserRole, WorkItemType, WorkItemStatus, WorkItemSeverity } from '@/lib/types'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Comma-separated tags; a missing field (e.g. the plan page's quick-add) means none. */
function parseTags(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

async function requireUser() {
  const authUser = await authAdapter.getUser()
  if (!authUser) redirect('/login')
  return authUser
}

/** requireUser + write authorization on every target (see lib/db/authz.ts). */
async function requireWriter(...targets: WriteTarget[]) {
  const authUser = await requireUser()
  await assertCanWrite(authUser.id, ...targets)
  return authUser
}

async function currentEditor() {
  return { id: (await requireUser()).id, kind: 'user' as const }
}

/**
 * Load an integration the caller may act on. 'admin' (create/edit/delete) needs
 * owner/admin in the integration's org; 'member' (sync, scope lookups) needs a
 * non-viewer membership. Unknown or foreign connections read as not found.
 */
async function requireIntegration(id: string, userId: string, level: 'admin' | 'member') {
  const integration = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
  if (!integration) return { error: 'Connection not found.' as const }
  const allowed = level === 'admin'
    ? await isOrgAdmin(integration.organizationId, userId)
    : await canCreateProductIn(userId, integration.organizationId)
  if (!allowed) return { error: level === 'admin' ? 'Only an org owner or admin can manage integrations.' : 'Connection not found.' }
  return integration
}

function emptySync(error: string): import('@/lib/integrations/types').SyncResult {
  return { created: 0, updated: 0, unchanged: 0, tasksCreated: 0, tasksUpdated: 0, prsUpdated: 0, error }
}

async function getUserProfile(userId: string) {
  return db.query.users.findFirst({ where: eq(users.id, userId) })
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export async function createProductAction(formData: FormData) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!(await canCreateProductIn(authUser.id, profile?.organizationId))) throw new ForbiddenError(VIEW_ONLY_MESSAGE)

  const name = formData.get('name') as string
  const slugRaw = (formData.get('slug') as string) || slugify(name)
  const description = formData.get('description') as string
  const tags = parseTags(formData.get('tags') as string)

  const product = await createProduct(
    {
      name,
      slug: slugRaw,
      description,
      tags,
      organizationId: profile?.organizationId ?? undefined,
    },
    authUser.id,
  )

  redirect(`/products/${product.slug}`)
}

export async function updateProductAction(id: string, formData: FormData) {
  const authUser = await requireWriter({ productId: id })

  const name = formData.get('name') as string
  const description = formData.get('description') as string
  const tags = parseTags(formData.get('tags') as string)
  const slug = formData.get('slug') as string

  const updated = await updateProduct(id, { name, description, tags }, authUser.id)
  if (!updated) return { error: 'Only the product\'s creator, or an org owner/admin, can edit it.' }

  revalidatePath('/products')
  redirect(`/products/${slug}`)
}

/** Save just the description, from the product page's Description tab. */
export async function updateProductDescriptionAction(id: string, slug: string, description: string) {
  const authUser = await requireWriter({ productId: id })
  const updated = await updateProduct(id, { description }, authUser.id)
  if (!updated) return { error: 'Only the product\'s creator, or an org owner/admin, can edit it.' }
  revalidatePath('/products')
  revalidatePath(`/products/${slug}`)
}

export async function archiveProductAction(id: string, slug: string) {
  const authUser = await requireWriter({ productId: id })
  if (!(await canDeleteProduct(authUser.id, id))) {
    return { error: 'Only the product\'s creator, or an org owner/admin, can archive it.' }
  }
  await archiveProduct(id, await currentEditor())
  revalidatePath('/products')
  revalidatePath(`/products/${slug}`)
}

export async function restoreProductAction(id: string, slug: string) {
  const authUser = await requireUser()
  const archived = await db.query.products.findFirst({ where: eq(products.id, id) })
  if (!(await canDeleteProduct(authUser.id, id)) || !(await canCreateProductIn(authUser.id, archived?.organizationId))) {
    return { error: 'Only the product\'s creator, or an org owner/admin, can restore it.' }
  }
  await restoreProduct(id, await currentEditor())
  revalidatePath('/products')
  revalidatePath(`/products/${slug}`)
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export async function createAssetAction(productId: string, productSlug: string, formData: FormData) {
  await requireWriter({ productId })

  const name = formData.get('name') as string
  const type = formData.get('type') as 'app' | 'service' | 'library' | 'datastore' | 'platform'
  const description = formData.get('description') as string
  const tags = parseTags(formData.get('tags') as string)
  const repositoryUrl = (formData.get('repositoryUrl') as string) || undefined
  const repoPath = (formData.get('repoPath') as string) || undefined
  const documentationUrl = (formData.get('documentationUrl') as string) || undefined

  const asset = await createAsset({
    productId,
    name,
    type,
    description,
    tags,
    repositoryUrl,
    repoPath,
    documentationUrl,
  }, await currentEditor())

  revalidatePath(`/products/${productSlug}`)
}

export async function updateAssetAction(id: string, productSlug: string, formData: FormData) {
  const authUser = await requireWriter({ assetId: id })

  const name = formData.get('name') as string
  const type = formData.get('type') as 'app' | 'service' | 'library' | 'datastore' | 'platform'
  const description = formData.get('description') as string
  const tags = parseTags(formData.get('tags') as string)
  const health = formData.get('health') as 'healthy' | 'warning' | 'critical'
  const techDebtRaw = formData.get('techDebtScore') as string
  const repositoryUrl = (formData.get('repositoryUrl') as string) || undefined
  const repoPath = (formData.get('repoPath') as string) || undefined
  const documentationUrl = (formData.get('documentationUrl') as string) || undefined
  const layerRaw = formData.get('layer')

  await updateAsset(id, {
    name,
    type,
    description,
    tags,
    health,
    techDebtScore: techDebtRaw ? parseInt(techDebtRaw, 10) : undefined,
    repositoryUrl,
    repoPath,
    documentationUrl,
    // Absent field = form without the input (no change); blank = clear.
    ...(layerRaw !== null ? { layer: (layerRaw as string).trim() || null } : {}),
  }, await currentEditor())

  revalidatePath(`/products/${productSlug}`)
}

export async function archiveAssetAction(id: string, productSlug: string, reason?: string) {
  const authUser = await requireWriter({ assetId: id })
  if (!(await canDeleteAsset(authUser.id, id))) {
    return { error: 'Only the asset\'s creator/owner, or an org owner/admin, can archive it.' }
  }
  await archiveAsset(id, reason, await currentEditor())
  revalidatePath(`/products/${productSlug}`)
  revalidatePath(`/assets/${id}`)
  revalidatePath('/assets')
}

export async function restoreAssetAction(id: string, productSlug: string) {
  const authUser = await requireWriter({ assetId: id })
  if (!(await canDeleteAsset(authUser.id, id))) {
    return { error: 'Only the asset\'s creator/owner, or an org owner/admin, can restore it.' }
  }
  await restoreAsset(id, await currentEditor())
  revalidatePath(`/products/${productSlug}`)
  revalidatePath(`/assets/${id}`)
  revalidatePath('/assets')
}

export async function setAssetOwnersAction(assetId: string, productSlug: string, userIds: string[]) {
  await requireWriter({ assetId })
  try {
    await setAssetOwners(assetId, userIds, await currentEditor())
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: err.message }
    throw err
  }
  revalidatePath(`/products/${productSlug}`)
  revalidatePath(`/assets/${assetId}`)
  revalidatePath('/my-work')
}

/** Update just the long-form content (description / notes) from the asset detail page. */
export async function updateAssetContentAction(
  assetId: string,
  productSlug: string,
  content: { description?: string; notes?: string },
) {
  const authUser = await requireWriter({ assetId })
  await updateAsset(assetId, content, await currentEditor())
  revalidatePath(`/assets/${assetId}`)
  revalidatePath(`/products/${productSlug}`)
}

// ---------------------------------------------------------------------------
// Code Plans
// ---------------------------------------------------------------------------

export async function createCodePlanAction(formData: FormData) {
  const authUser = await requireUser()

  const title = formData.get('title') as string
  const description = formData.get('description') as string
  const productId = formData.get('productId') as string
  await assertCanWrite(authUser.id, { productId })
  const type = formData.get('type') as 'refactor' | 'feature' | 'improvement' | 'bugfix'
  const tags = parseTags(formData.get('tags') as string)
  const deadline = (formData.get('deadline') as string) || undefined

  const specId = (formData.get('specId') as string) || undefined
  if (specId && (await getSpec(specId, authUser.id)).productId !== productId) throw new Error('Spec must belong to this product')
  const plan = await createCodePlan(
    {
      title,
      description,
      productId,
      type,
      tags,
      targetAssetIds: [],
      deadline,
    },
    authUser.id,
  )

  if (specId) await linkSpec(specId, 'code_plan', plan.id, 'references', authUser.id)
  redirect(`/plans/${plan.id}`)
}

export async function updateCodePlanAction(id: string, formData: FormData) {
  await requireWriter({ codePlanId: id })

  const title = formData.get('title') as string
  const description = formData.get('description') as string
  const type = formData.get('type') as 'refactor' | 'feature' | 'improvement' | 'bugfix'
  const tags = parseTags(formData.get('tags') as string)
  const deadline = (formData.get('deadline') as string) || undefined
  const ownerRaw = formData.get('ownerId') as string | null
  const ownerId = ownerRaw === null ? undefined : ownerRaw || null

  await updateCodePlan(id, { title, description, type, tags, deadline, ownerId }, await currentEditor())

  revalidatePath(`/plans/${id}`)
}

export async function activatePlanAction(id: string) {
  await requireWriter({ codePlanId: id })
  try {
    await updateCodePlan(id, { status: 'active' }, await currentEditor())
  } catch (err) {
    // A review-workflow extension can block activation; its reasons go back to the UI.
    return { error: err instanceof Error ? err.message : 'Could not activate the plan.' }
  }
  revalidatePath(`/plans/${id}`)
  return {}
}

/** What the complete and ship dialogs submit: the open items ticked as delivered, and what the work changed in the record. */
export type CloseOutInput = { resolveWorkItemIds?: string[]; recordChanges?: RecordChange[] }

const closeOutOptions = ({ resolveWorkItemIds = [], recordChanges = [] }: CloseOutInput) => ({
  resolveLinkedWorkItems: resolveWorkItemIds.length ? resolveWorkItemIds : undefined,
  recordChanges: recordChangeInput.array().max(100).parse(recordChanges),
  acceptRecordChanges: true,
})

function closeOutSummary(result: (CloseOutResult & RecordCloseOut) | null) {
  const changes = result?.recordChanges ?? []
  if (changes.some((c) => c.outcome === 'accepted')) revalidatePath('/assets/[id]', 'page')
  if (result?.resolvedWorkItems.length) revalidatePath('/work-items')
  return {
    resolved: result?.resolvedWorkItems.length ?? 0,
    recorded: changes.filter((c) => c.outcome === 'accepted').length,
    recordErrors: changes.flatMap((c) => (c.error ? [c.error] : [])),
  }
}

export async function completePlanAction(id: string, input: CloseOutInput = {}) {
  await requireWriter({ codePlanId: id })
  const result = await completePlan(id, closeOutOptions(input), await currentEditor())
  if (result) {
    // Write-back: comment on mirrored tracker issues linked to this plan.
    const { notifyPlanCompleted } = await import('@/lib/integrations/writeback')
    await notifyPlanCompleted(id)
  }
  revalidatePath(`/plans/${id}`)
  return closeOutSummary(result)
}

export async function deleteCodePlanAction(id: string) {
  const authUser = await requireWriter({ codePlanId: id })
  if (!(await canDeleteCodePlan(authUser.id, id))) {
    return { error: 'Only the plan\'s creator, or an org owner/admin, can delete it.' }
  }
  await deleteCodePlan(id, authUser.id)
  revalidatePath('/plans')
  redirect('/plans')
}

// ---------------------------------------------------------------------------
// Plan assets (per-asset branch/PR tracking)
// ---------------------------------------------------------------------------

export async function addPlanAssetAction(codePlanId: string, assetId: string) {
  await requireWriter({ codePlanId }, { assetId })
  await addPlanAsset(codePlanId, assetId, await currentEditor())
  revalidatePath(`/plans/${codePlanId}`)
}

export async function removePlanAssetAction(codePlanId: string, assetId: string) {
  await requireWriter({ codePlanId }, { assetId })
  await removePlanAsset(codePlanId, assetId, await currentEditor())
  revalidatePath(`/plans/${codePlanId}`)
}

export async function updatePlanAssetAction(codePlanId: string, assetId: string, formData: FormData) {
  await requireWriter({ codePlanId }, { assetId })
  await updatePlanAsset(codePlanId, assetId, {
    branch: (formData.get('branch') as string) || null,
    prUrl: (formData.get('prUrl') as string) || null,
    prStatus: (formData.get('prStatus') as 'none' | 'draft' | 'open' | 'merged' | 'closed') || 'none',
    notes: (formData.get('notes') as string) || null,
  }, await currentEditor())
  revalidatePath(`/plans/${codePlanId}`)
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** Every page that lists tasks: a work item's show on each plan it is linked to. */
function revalidateTasks() {
  revalidatePath('/plans/[id]', 'page')
  revalidatePath('/plans')
  revalidatePath('/work-items')
}

export async function createTaskAction(owner: TaskOwner, formData: FormData) {
  owner = taskOwner(owner)
  const authUser = await requireWriter(owner)

  const title = formData.get('title') as string
  const description = (formData.get('description') as string) || ''
  const priority = (formData.get('priority') as 'low' | 'medium' | 'high' | 'critical') || 'medium'
  const tags = parseTags(formData.get('tags') as string)
  const estimatedEffortRaw = formData.get('estimatedEffort') as string
  const assigneeId = (formData.get('assigneeId') as string) || undefined
  const assetId = (formData.get('assetId') as string) || undefined
  if (assetId) await assertCanWrite(authUser.id, { assetId })

  await createTask({
    ...owner,
    title,
    description,
    priority,
    tags,
    estimatedEffort: estimatedEffortRaw ? parseFloat(estimatedEffortRaw) : undefined,
    assigneeId: assigneeId || undefined,
    assetId: assetId || undefined,
    startDate: (formData.get('startDate') as string) || undefined,
    endDate: (formData.get('endDate') as string) || undefined,
  }, await currentEditor())

  revalidateTasks()
}

/** A work item's own tasks, for panels that load them on the client. */
export async function listWorkItemTasksAction(workItemId: string) {
  const authUser = await requireUser()
  return getTasks(authUser.id, { workItemId })
}

/** Put a task after another in the same list, or first (null). */
export async function moveTaskAfterAction(id: string, afterTaskId: string | null) {
  await requireWriter({ taskId: id })
  await moveTaskAfter(id, afterTaskId, await currentEditor())
  revalidateTasks()
}

/**
 * Runs a task change, returning a review workflow block as `{ error }`:
 * production builds hide the text of errors thrown from server actions.
 */
async function gated(fn: () => Promise<unknown>): Promise<{ error: string } | undefined> {
  try {
    await fn()
  } catch (err) {
    if (err instanceof ReviewGateError) return { error: err.message }
    throw err
  }
}

export async function updateTaskAction(id: string, formData: FormData) {
  await requireWriter({ taskId: id })

  const title = formData.get('title') as string
  const description = (formData.get('description') as string) || ''
  const status = formData.get('status') as 'not_started' | 'in_progress' | 'done'
  const priority = (formData.get('priority') as 'low' | 'medium' | 'high' | 'critical') || 'medium'
  const tags = parseTags(formData.get('tags') as string)
  const estimatedEffortRaw = formData.get('estimatedEffort') as string
  const actualEffortRaw = formData.get('actualEffort') as string
  const assigneeId = formData.get('assigneeId') as string

  const blocked = await gated(async () => updateTask(id, {
    title,
    description,
    status,
    priority,
    tags,
    estimatedEffort: estimatedEffortRaw ? parseFloat(estimatedEffortRaw) : undefined,
    actualEffort: actualEffortRaw ? parseFloat(actualEffortRaw) : undefined,
    assigneeId: assigneeId === '' ? null : assigneeId,
    percentComplete: formData.get('percentComplete') ? parseInt(formData.get('percentComplete') as string, 10) : undefined,
    startDate: (formData.get('startDate') as string) || undefined,
    endDate: (formData.get('endDate') as string) || undefined,
  }, await currentEditor()))
  if (blocked) return blocked

  revalidateTasks()
}

export async function updateTaskStatusAction(id: string, status: 'not_started' | 'in_progress' | 'done') {
  await requireWriter({ taskId: id })
  const blocked = await gated(async () => updateTaskStatus(id, status, await currentEditor()))
  if (blocked) return blocked
  revalidateTasks()
}

export async function deleteTaskAction(id: string) {
  const authUser = await requireWriter({ taskId: id })
  if (!(await canDeleteTask(authUser.id, id))) {
    return { error: 'Only the task\'s assignee/creator, or an org owner/admin, can delete it.' }
  }
  await deleteTask(id, await currentEditor())
  revalidateTasks()
}

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------

export async function inviteMemberAction(formData: FormData) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!profile?.organizationId) return { error: 'You are not part of an organization.' }
  if (!(await isOrgAdmin(profile.organizationId, authUser.id))) return { error: 'Only an org owner or admin can invite members.' }

  const email = formData.get('email') as string
  const role = (formData.get('role') as UserRole) || 'editor'
  const name = (formData.get('name') as string) || email.split('@')[0]

  const gate = await getEnterpriseHooks().inviteGate({ email, invitedById: authUser.id })
  if (!gate.allowed) return { error: gate.reason ?? 'You can\'t invite anyone to this workspace right now.' }

  const tempPassword = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  const newUserId = await authAdapter.adminCreateUser(email, tempPassword, name)

  await db
    .update(users)
    .set({ organizationId: profile.organizationId, role })
    .where(eq(users.id, newUserId))

  await db.insert(organizationMembers).values({
    userId: newUserId,
    organizationId: profile.organizationId,
    role,
    joinedAt: new Date(),
    ...createdBy({ id: authUser.id }),
  })

  revalidatePath('/team')

  // Email-first: send a set-password invite link; fall back to showing the
  // temp password when email isn't configured.
  try {
    const { randomBytes } = await import('crypto')
    const token = randomBytes(32).toString('hex')
    await db.insert(emailVerificationTokens).values({
      userId: newUserId,
      newEmail: email,
      purpose: 'invite',
      token,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    })
    const { sendInviteEmail } = await import('@/lib/email')
    const org = profile.organizationId
      ? await db.query.organizations.findFirst({ where: eq(organizations.id, profile.organizationId) })
      : null
    const sent = await sendInviteEmail(email, profile.name, org?.name ?? 'your team', token)
    if (sent) return { emailSent: true as const }
  } catch (err) {
    console.error('[invite] email failed, falling back to temp password:', err)
  }
  return { tempPassword }
}

export async function changeMemberRoleAction(memberUserId: string, role: UserRole) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!profile?.organizationId) return
  // Only the org's actual owner may change roles — see lib/db/authz.ts.
  if (!(await isOrgOwner(profile.organizationId, authUser.id))) return

  await db
    .update(organizationMembers)
    .set({ role })
    .where(
      and(
        eq(organizationMembers.userId, memberUserId),
        eq(organizationMembers.organizationId, profile.organizationId),
      ),
    )

  await db.update(users).set({ role }).where(eq(users.id, memberUserId))

  revalidatePath('/team')
}

export async function removeMemberAction(memberUserId: string) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!profile?.organizationId) return
  // Only the org's actual owner may remove members — see lib/db/authz.ts.
  if (!(await isOrgOwner(profile.organizationId, authUser.id))) return

  await db
    .delete(organizationMembers)
    .where(
      and(
        eq(organizationMembers.userId, memberUserId),
        eq(organizationMembers.organizationId, profile.organizationId),
      ),
    )

  const { clearProductAccessForUserInOrg } = await import('@/lib/db/product-access')
  const { revokeAllApiKeysForUser } = await import('@/lib/mcp/auth')
  await clearProductAccessForUserInOrg(memberUserId, profile.organizationId)
  await revokeAllApiKeysForUser(memberUserId)

  await db
    .update(users)
    .set({ organizationId: null, role: 'viewer' })
    .where(eq(users.id, memberUserId))

  revalidatePath('/team')
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function updateProfileAction(formData: FormData) {
  const authUser = await requireUser()

  const name = (formData.get('name') as string)?.trim()
  if (!name) return { error: 'Name is required.' }

  await db.update(users).set({ name }).where(eq(users.id, authUser.id))

  revalidatePath('/settings')
  return { success: true }
}

export async function requestEmailChangeAction(formData: FormData) {
  const authUser = await requireUser()

  const newEmail = (formData.get('newEmail') as string)?.trim().toLowerCase()
  if (!newEmail) return { error: 'Email is required.' }

  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (!emailRe.test(newEmail)) return { error: 'Please enter a valid email address.' }

  const profile = await getUserProfile(authUser.id)
  if (newEmail === profile?.email) return { error: 'That is already your current email address.' }

  const taken = await db.query.users.findFirst({ where: eq(users.email, newEmail) })
  if (taken) return { error: 'That email address is already in use.' }

  // Delete any existing pending token for this user (one in-flight change at a time)
  await db
    .delete(emailVerificationTokens)
    .where(eq(emailVerificationTokens.userId, authUser.id))

  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)

  await db.insert(emailVerificationTokens).values({
    userId: authUser.id,
    newEmail,
    purpose: 'email_change',
    token,
    expiresAt,
  })

  const { sendEmailVerificationEmail } = await import('@/lib/email')
  await sendEmailVerificationEmail(profile?.email ?? '', profile?.name ?? 'there', token, newEmail)

  return { pending: true, newEmail }
}

export async function cancelEmailChangeAction() {
  const authUser = await requireUser()
  await db
    .delete(emailVerificationTokens)
    .where(eq(emailVerificationTokens.userId, authUser.id))
  revalidatePath('/settings')
  return { success: true }
}

export async function changePasswordAction(formData: FormData) {
  const authUser = await requireUser()

  const currentPassword = formData.get('currentPassword') as string
  const newPassword = formData.get('newPassword') as string
  const confirmPassword = formData.get('confirmPassword') as string

  if (newPassword !== confirmPassword) return { error: 'Passwords do not match.' }
  if (newPassword.length < MIN_PASSWORD_LENGTH) return { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }

  const profile = await getUserProfile(authUser.id)
  if (!profile?.passwordHash) return { error: 'Password change is not available for this account.' }

  const bcrypt = await import('bcryptjs')
  const valid = await bcrypt.compare(currentPassword, profile.passwordHash)
  if (!valid) return { error: 'Current password is incorrect.' }

  const hash = await bcrypt.hash(newPassword, 10)
  await db.update(users).set({ passwordHash: hash }).where(eq(users.id, authUser.id))
  // Sign out everywhere else; this browser stays signed in.
  const { endOtherSessions } = await import('@/lib/auth/local')
  await endOtherSessions(authUser.id, { keepCurrent: true })

  return { success: true }
}

// ---------------------------------------------------------------------------
// Work Items
// ---------------------------------------------------------------------------

export async function createWorkItemAction(formData: FormData) {
  const assetId = (formData.get('assetId') as string) || undefined
  const authUser = await requireWriter({ productId: formData.get('productId') as string }, ...(assetId ? [{ assetId }] : []))

  const specId = (formData.get('specId') as string) || undefined
  if (specId && (await getSpec(specId, authUser.id)).productId !== formData.get('productId')) throw new Error('Spec must belong to this product')
  const item = await createWorkItem(
    {
      productId: formData.get('productId') as string,
      assetId: (formData.get('assetId') as string) || undefined,
      area: (formData.get('area') as string) || undefined,
      type: (formData.get('type') as WorkItemType) || 'feature',
      title: formData.get('title') as string,
      description: (formData.get('description') as string) ?? '',
      severity: (formData.get('severity') as WorkItemSeverity) || 'medium',

      ownerId: (formData.get('ownerId') as string) || undefined,
      tags: parseTags((formData.get('tags') as string) ?? ''),
    },
    authUser.id,
  )

  if (specId) await linkSpec(specId, 'work_item', item.id, undefined, authUser.id)
  revalidatePath('/work-items')
  return { id: item.id }
}

export async function updateWorkItemAction(id: string, formData: FormData) {
  await requireWriter({ workItemId: id })

  const item = await updateWorkItem(id, {
    title: formData.get('title') as string,
    description: (formData.get('description') as string) ?? '',
    type: (formData.get('type') as WorkItemType) || undefined,
    status: (formData.get('status') as WorkItemStatus) || undefined,
    severity: (formData.get('severity') as WorkItemSeverity) || undefined,
    assetId: (formData.get('assetId') as string) || null,
    area: (formData.get('area') as string) || null,

    ownerId: ((formData.get('ownerId') as string | null) ?? undefined) === undefined ? undefined : (formData.get('ownerId') as string) || null,
    tags: parseTags((formData.get('tags') as string) ?? ''),
  }, await currentEditor())
  if (!item) return { error: 'Work item not found.' }

  revalidatePath('/work-items')
  return { id }
}

/** Record a triage decision on an external work item (lib/db/intake.ts). */
export async function triageWorkItemAction(id: string, input: { state: TriageState; declineReason?: DeclineReason | null; note?: string | null }) {
  await requireWriter({ workItemId: id })
  try {
    const item = await triageWorkItem(id, input, await currentEditor())
    if (!item) return { error: 'Work item not found.' }
    revalidatePath('/work-items')
    return { ok: true as const, status: item.status, triageState: item.triageState }
  } catch (err) {
    if (err instanceof IntakeError) return { error: err.message }
    throw err
  }
}

export async function updateWorkItemStatusAction(id: string, status: WorkItemStatus) {
  await requireWriter({ workItemId: id })
  await updateWorkItemStatus(id, status, await currentEditor())
  revalidatePath('/work-items')
}

export async function deleteWorkItemAction(id: string) {
  const authUser = await requireWriter({ workItemId: id })
  if (!(await canDeleteWorkItem(authUser.id, id))) {
    return { error: 'Only the reporter/owner, or an org owner/admin, can delete this work item.' }
  }
  await deleteWorkItem(id, await currentEditor())
  revalidatePath('/work-items')
}

export async function linkWorkItemToPlanAction(workItemId: string, codePlanId: string) {
  await requireWriter({ workItemId }, { codePlanId })
  await linkWorkItemToPlan(workItemId, codePlanId, await currentEditor())
  revalidatePath('/work-items')
  revalidatePath(`/plans/${codePlanId}`)
}

export async function unlinkWorkItemFromPlanAction(workItemId: string, codePlanId: string) {
  await requireWriter({ workItemId }, { codePlanId })
  await unlinkWorkItemFromPlan(workItemId, codePlanId, await currentEditor())
  revalidatePath('/work-items')
  revalidatePath(`/plans/${codePlanId}`)
}

// ---------------------------------------------------------------------------
// Asset dependencies
// ---------------------------------------------------------------------------

export async function addAssetDependencyAction(productSlug: string, formData: FormData) {
  await requireWriter({ assetId: formData.get('sourceAssetId') as string }, { assetId: formData.get('targetAssetId') as string })
  await createAssetDependency({
    sourceAssetId: formData.get('sourceAssetId') as string,
    targetAssetId: formData.get('targetAssetId') as string,
    dependencyType:
      (formData.get('dependencyType') as 'depends_on' | 'integrates_with' | 'aggregates') ||
      'depends_on',
    description: (formData.get('description') as string) || undefined,
  }, await currentEditor())
  revalidatePath(`/products/${productSlug}`)
}

export async function removeAssetDependencyAction(id: string, productSlug: string) {
  await requireWriter({ assetDependencyId: id })
  await deleteAssetDependency(id, await currentEditor())
  revalidatePath(`/products/${productSlug}`)
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

export async function createIntegrationAction(formData: FormData) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!profile?.organizationId) return { error: 'You are not part of an organization.' }
  if (!(await isOrgAdmin(profile.organizationId, authUser.id))) return { error: 'Only an org owner or admin can manage integrations.' }

  const provider = formData.get('provider') as string
  const name = formData.get('name') as string
  const repo = (formData.get('repo') as string) || undefined
  const baseUrl = (formData.get('baseUrl') as string) || undefined
  const authRef = (formData.get('authRef') as string) || undefined
  const token = (formData.get('token') as string)?.trim() || undefined
  const productId = (formData.get('productId') as string) || undefined

  if (!productId) return { error: 'Select a target product for mirrored items.' }
  await assertCanWrite(authUser.id, { productId })
  if (!token && !authRef) return { error: 'Provide a token, or an env-var name that holds one.' }

  await createIntegration({
    organizationId: profile.organizationId,
    provider,
    name,
    authRef,
    token,
    config: { repo, baseUrl, productId },
  }, await currentEditor())

  revalidatePath('/integrations')
  return {}
}

export async function updateIntegrationAction(id: string, formData: FormData) {
  const authUser = await requireUser()
  const profile = await getUserProfile(authUser.id)
  if (!profile?.organizationId) return { error: 'No workspace found.' }
  const existing = await requireIntegration(id, authUser.id, 'admin')
  if ('error' in existing) return { error: existing.error }

  const name = formData.get('name') as string
  const repo = (formData.get('repo') as string) || undefined
  const baseUrl = (formData.get('baseUrl') as string) || undefined
  const authRef = (formData.get('authRef') as string) || undefined
  const token = (formData.get('token') as string)?.trim() || undefined
  const productId = (formData.get('productId') as string) || undefined
  if (!productId) return { error: 'Select a target product for mirrored items.' }
  await assertCanWrite(authUser.id, { productId })

  try {
    await updateIntegration(id, {
      name,
      // token undefined keeps the stored credential; authRef only set when provided
      token,
      ...(authRef !== undefined ? { authRef } : {}),
      config: { repo, baseUrl, productId },
    }, await currentEditor())
  } catch (err) {
    if (err instanceof IntegrationScopeChangeError) return { error: err.message }
    throw err
  }
  revalidatePath('/integrations')
  return { ok: true as const }
}

export async function deleteIntegrationAction(id: string) {
  const authUser = await requireUser()
  const existing = await requireIntegration(id, authUser.id, 'admin')
  if ('error' in existing) throw new ForbiddenError(existing.error)
  await deleteIntegration(id, await currentEditor())
  revalidatePath('/integrations')
}

export async function syncIntegrationAction(id: string) {
  const authUser = await requireUser()
  const existing = await requireIntegration(id, authUser.id, 'member')
  if ('error' in existing) return emptySync(existing.error)
  const { syncConnection } = await import('@/lib/integrations/sync')
  const result = await syncConnection(id)
  revalidatePath('/integrations')
  revalidatePath('/work-items')
  return result
}

// ---------------------------------------------------------------------------
// Plan ↔ external scope (milestone) linking
// ---------------------------------------------------------------------------

export async function listPlanScopesAction(connectionId: string) {
  const authUser = await requireUser()
  const integration = await requireIntegration(connectionId, authUser.id, 'member')
  if ('error' in integration) return { error: integration.error, scopes: undefined }

  const { getConnector } = await import('@/lib/integrations/registry')
  const connector = getConnector(integration.provider)
  if (!connector?.listScopes) return { error: 'This provider does not support scopes.', scopes: undefined }

  const { resolveConnectionToken } = await import('@/lib/integrations/secrets')
  const token = resolveConnectionToken(integration)
  if (!token) return { error: 'Auth token not found — paste a token on the connection or set its env var.', scopes: undefined }

  try {
    const config = (integration.config ?? {}) as import('@/lib/integrations/types').IntegrationConfig
    const scopes = await connector.listScopes({ token }, config)
    return { scopes, error: undefined }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), scopes: undefined }
  }
}

export async function linkPlanScopeAction(
  planId: string,
  connectionId: string,
  scopeId: string,
  scopeTitle: string,
  scopeUrl?: string,
) {
  const authUser = await requireWriter({ codePlanId: planId })
  const integration = await requireIntegration(connectionId, authUser.id, 'member')
  if ('error' in integration) return emptySync(integration.error)

  await linkPlanToExternalScope(planId, {
    provider: integration.provider,
    connectionId,
    externalId: scopeId,
    externalKey: scopeTitle,
    externalUrl: scopeUrl,
  }, await currentEditor())

  // Pull the scope's tasks immediately for instant feedback.
  const { syncConnection } = await import('@/lib/integrations/sync')
  const result = await syncConnection(connectionId)

  revalidatePath(`/plans/${planId}`)
  return result
}

export async function unlinkPlanScopeAction(planId: string) {
  await requireWriter({ codePlanId: planId })
  await unlinkPlanFromExternalScope(planId, await currentEditor())
  revalidatePath(`/plans/${planId}`)
}

// ---------------------------------------------------------------------------
// API keys (MCP access)
// ---------------------------------------------------------------------------

export async function createApiKeyAction(formData: FormData) {
  const authUser = await requireUser()
  const { createApiKey } = await import('@/lib/mcp/auth')
  const name = (formData.get('name') as string) || 'Unnamed key'
  const requested = formData.get('scope')
  const scope = requested === 'write' || requested === 'review' || requested === 'author' ? requested : 'read'
  const key = await createApiKey(authUser.id, name, scope)
  revalidatePath('/settings')
  return key // plaintext shown once in the UI, never again
}

export async function revokeApiKeyAction(id: string) {
  const authUser = await requireUser()
  const { revokeApiKey } = await import('@/lib/mcp/auth')
  await revokeApiKey(id, authUser.id)
  revalidatePath('/settings')
}

// Narrow row-level edits (inline list editing)
export async function updateTaskPriorityAction(id: string, priority: 'low' | 'medium' | 'high' | 'critical') {
  await requireWriter({ taskId: id })
  await updateTask(id, { priority }, await currentEditor())
  revalidateTasks()
}

/** Give a task to another plan, or to a work item it turns out to be a step of. */
export async function moveTaskAction(id: string, owner: TaskOwner) {
  owner = taskOwner(owner)
  await requireWriter({ taskId: id }, owner)
  const blocked = await gated(async () => moveTask(id, owner, await currentEditor()))
  if (blocked) return blocked
  revalidateTasks()
}

export async function updateTaskAssigneeAction(id: string, assigneeId: string | null) {
  await requireWriter({ taskId: id })
  await updateTask(id, { assigneeId }, await currentEditor())
  revalidateTasks()
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

export async function createReleaseAction(formData: FormData) {
  const authUser = await requireWriter({ productId: formData.get('productId') as string })
  const release = await createRelease(
    {
      productId: formData.get('productId') as string,
      name: formData.get('name') as string,
      description: (formData.get('description') as string) || '',
      tags: parseTags(formData.get('tags') as string),
    },
    authUser.id,
  )
  revalidatePath('/releases')
  return release.id
}

export async function updateReleaseAction(id: string, formData: FormData) {
  await requireWriter({ releaseId: id })
  await updateRelease(id, {
    name: formData.get('name') as string,
    description: (formData.get('description') as string) || '',
    tags: parseTags(formData.get('tags') as string),
  }, await currentEditor())
  revalidatePath(`/releases/${id}`)
  revalidatePath('/releases')
}

/** `resolveWorkItemIds` applies when shipping: the linked open work items ticked in the ship dialog. */
export async function setReleaseStatusAction(
  id: string,
  status: 'planned' | 'in_progress' | 'shipped' | 'abandoned',
  input: CloseOutInput = {},
) {
  await requireWriter({ releaseId: id })
  let result: Awaited<ReturnType<typeof shipRelease>> = null
  if (status === 'shipped') {
    result = await shipRelease(id, closeOutOptions(input), await currentEditor())
  } else {
    await updateRelease(id, { status }, await currentEditor())
  }
  revalidatePath(`/releases/${id}`)
  revalidatePath('/releases')
  return closeOutSummary(result)
}

export async function deleteReleaseAction(id: string) {
  const authUser = await requireWriter({ releaseId: id })
  if (!(await canDeleteRelease(authUser.id, id))) {
    return { error: 'Only the release\'s creator, or an org owner/admin, can delete it.' }
  }
  await deleteRelease(id, await currentEditor())
  revalidatePath('/releases')
  redirect('/releases')
}

export async function attachPlanToReleaseAction(codePlanId: string, releaseId: string) {
  await requireWriter({ codePlanId }, { releaseId })
  await attachPlanToRelease(codePlanId, releaseId, await currentEditor())
  revalidatePath(`/releases/${releaseId}`)
  revalidatePath(`/plans/${codePlanId}`)
}

export async function detachPlanFromReleaseAction(codePlanId: string, releaseId: string) {
  await requireWriter({ codePlanId }, { releaseId })
  await detachPlanFromRelease(codePlanId, await currentEditor())
  revalidatePath(`/releases/${releaseId}`)
  revalidatePath(`/plans/${codePlanId}`)
}

export async function setReleaseAssetAction(releaseId: string, assetId: string, formData: FormData) {
  await requireWriter({ releaseId }, { assetId })
  const version = ((formData.get('version') as string) || '').trim()
  const notes = ((formData.get('notes') as string) || '').trim()
  await setReleaseAsset(releaseId, assetId, { version: version || null, notes: notes || null }, await currentEditor())
  revalidatePath(`/releases/${releaseId}`)
}

export async function removeReleaseAssetAction(releaseId: string, assetId: string) {
  await requireWriter({ releaseId }, { assetId })
  await removeReleaseAsset(releaseId, assetId, await currentEditor())
  revalidatePath(`/releases/${releaseId}`)
}

// ---------------------------------------------------------------------------
// Asset design log
// ---------------------------------------------------------------------------

export async function addDesignNoteAction(assetId: string, formData: FormData) {
  const authUser = await requireWriter({ assetId })
  const releaseId = (formData.get('releaseId') as string) || undefined
  const codePlanId = (formData.get('codePlanId') as string) || undefined
  await createDesignNote({
    assetId,
    title: formData.get('title') as string,
    body: (formData.get('body') as string) || '',
    releaseId: releaseId === 'none' ? undefined : releaseId,
    codePlanId: codePlanId === 'none' ? undefined : codePlanId,
    authorKind: 'user',
    authorId: authUser.id,
  })
  revalidatePath(`/assets/${assetId}`)
}

export async function deleteDesignNoteAction(noteId: string, assetId: string) {
  await requireWriter({ designNoteId: noteId })
  await deleteDesignNote(noteId, await currentEditor())
  revalidatePath(`/assets/${assetId}`)
}

// ---------------------------------------------------------------------------
// Plan ↔ release picker (plan detail)
// ---------------------------------------------------------------------------

export async function setPlanReleaseAction(codePlanId: string, releaseId: string | null) {
  await requireWriter({ codePlanId }, ...(releaseId ? [{ releaseId }] : []))
  if (releaseId) {
    await attachPlanToRelease(codePlanId, releaseId, await currentEditor())
    revalidatePath(`/releases/${releaseId}`)
  } else {
    await detachPlanFromRelease(codePlanId, await currentEditor())
    revalidatePath('/releases')
  }
  revalidatePath(`/plans/${codePlanId}`)
}

// ---------------------------------------------------------------------------
// AI drafting (feature-flagged; drafts are returned for editing, never saved)
// ---------------------------------------------------------------------------

export async function draftReleaseNotesAction(releaseId: string): Promise<string> {
  const authUser = await requireUser()
  const { aiEnabled, draftReleaseNotes } = await import('@/lib/ai')
  if (!aiEnabled()) throw new Error('AI drafting is not enabled on this install.')
  const { getRelease } = await import('@/lib/db/queries')
  const release = await getRelease(releaseId, authUser.id)
  if (!release) throw new Error('Release not found or not accessible')
  return draftReleaseNotes(release)
}

export async function draftDesignNoteAction(
  assetId: string,
  codePlanId: string,
): Promise<{ title: string; body: string }> {
  const authUser = await requireUser()
  const { aiEnabled, draftDesignNote } = await import('@/lib/ai')
  if (!aiEnabled()) throw new Error('AI drafting is not enabled on this install.')
  const { getAssetDetail, getCodePlan } = await import('@/lib/db/queries')
  const [asset, plan] = await Promise.all([
    getAssetDetail(assetId, authUser.id),
    getCodePlan(codePlanId, authUser.id),
  ])
  if (!asset || !plan) throw new Error('Asset or plan not found or not accessible')
  return draftDesignNote({
    assetName: asset.name,
    assetDescription: asset.description || undefined,
    planTitle: plan.title,
    planDescription: plan.description || undefined,
    taskTitles: plan.tasks.filter((t) => t.status === 'done').map((t) => t.title),
  })
}

/** Save AI-drafted (then human-edited) release notes into the description. */
export async function saveReleaseDescriptionAction(releaseId: string, description: string) {
  await requireWriter({ releaseId })
  await updateRelease(releaseId, { description }, await currentEditor())
  revalidatePath(`/releases/${releaseId}`)
}

// ---------------------------------------------------------------------------
// Asset record (capabilities)
// ---------------------------------------------------------------------------

/** Record a change someone made on the asset's Record tab. */
export async function recordChangeAction(assetId: string, change: RecordChange): Promise<{ error?: string }> {
  await requireWriter({ assetId })
  const [result] = await recordDecidedChanges({ assetId }, [recordChangeInput.parse(change)], await currentEditor())
  revalidatePath(`/assets/${assetId}`)
  revalidatePath('/work-items')
  return result.error ? { error: result.error } : {}
}

/** Accept or reject a proposed change. `changed` means the core feature moved on and needs another look. */
export async function decideRecordProposalAction(assetId: string, decision: RecordDecision): Promise<{ error?: string }> {
  const [found] = await assetsOfProposals([decision.proposalId])
  if (!found || found[1] !== assetId) return { error: 'Proposal not found' }
  await requireWriter({ assetId })
  const { title, description, area, summary, specId, specVersion } = decision.edits ?? {}
  const edits = z.object(recordTextFields).parse({ title, description, area, summary, specId, specVersion })
  const [result] = await decideRecordProposals([{ ...decision, edits }], await currentEditor())
  revalidatePath(`/assets/${assetId}`)
  revalidatePath('/my-work')
  if (result.outcome === 'already_decided') return { error: 'Someone already decided this proposal.' }
  return result.error ? { error: result.error } : {}
}

/** Confirm several "still true" checks at once, each against the text the person was shown. */
export async function confirmStillTrueAction(
  assetId: string,
  checks: { proposalId: string; capabilityRevision?: number }[],
): Promise<{ error?: string }> {
  await requireWriter({ assetId })
  const found = new Map((await listRecordProposals([assetId], 'pending')).map((p) => [p.id, p]))
  const pending = checks.filter((c) => found.get(c.proposalId)?.kind === 'verify')
  const results = await decideRecordProposals(
    pending.map(({ proposalId, capabilityRevision }) => ({ proposalId, capabilityRevision, decision: 'accept' as const })),
    await currentEditor(),
  )
  revalidatePath(`/assets/${assetId}`)
  revalidatePath('/my-work')
  const failed = checks.length - results.filter((r) => r.outcome === 'accepted').length
  return failed ? { error: `${failed} of ${checks.length} couldn't be confirmed: they were decided or edited since. Check what is still listed.` } : {}
}

export async function updateCapabilityAction(id: string, assetId: string, formData: FormData) {
  await requireWriter({ capabilityId: id })
  await updateCapability(id, {
    title: formData.get('title') as string,
    description: (formData.get('description') as string) || '',
    area: ((formData.get('area') as string) || '').trim() || null,
  }, await currentEditor())
  revalidatePath(`/assets/${assetId}`)
}

export async function removeCapabilityAction(id: string, assetId: string, reason: string) {
  await requireWriter({ capabilityId: id })
  await removeCapability(id, reason.trim() || undefined, await currentEditor())
  revalidatePath(`/assets/${assetId}`)
}

// ---------------------------------------------------------------------------
// Product responsibilities (engineering manager / architect / contributor)
// ---------------------------------------------------------------------------

export async function addProductMemberAction(productId: string, productSlug: string, formData: FormData) {
  const authUser = await requireUser()
  const { addProductMember, isResponsibility } = await import('@/lib/db/responsibilities')
  const responsibility = String(formData.get('responsibility') ?? '')
  const userId = String(formData.get('userId') ?? '')
  if (!userId) return { error: 'Choose a person.' }
  if (!isResponsibility(responsibility)) return { error: 'Choose a responsibility.' }
  try {
    await addProductMember({ productId, userId, responsibility, area: (formData.get('area') as string) || null }, { id: authUser.id })
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not add responsibility.' }
  }
  revalidatePath(`/products/${productSlug}`)
  return {}
}

export async function removeProductMemberAction(id: string, productSlug: string) {
  const authUser = await requireUser()
  const { removeProductMember } = await import('@/lib/db/responsibilities')
  try {
    await removeProductMember(id, { id: authUser.id })
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not remove responsibility.' }
  }
  revalidatePath(`/products/${productSlug}`)
  return {}
}

// ---------------------------------------------------------------------------
// Product access (visibility allowlist)
// ---------------------------------------------------------------------------

export async function setProductAccessRestrictedAction(productId: string, productSlug: string, accessRestricted: boolean) {
  const authUser = await requireUser()
  const { setProductAccessRestricted } = await import('@/lib/db/product-access')
  const result = await setProductAccessRestricted(productId, accessRestricted, { id: authUser.id, kind: 'user' })
  if (!result) return { error: 'Not allowed or product is not in a workspace.' }
  revalidatePath(`/products/${productSlug}`)
  return result
}

export async function grantProductAccessAction(productId: string, productSlug: string, userId: string) {
  const authUser = await requireUser()
  const { grantProductAccess } = await import('@/lib/db/product-access')
  const result = await grantProductAccess(productId, userId, { id: authUser.id, kind: 'user' })
  if ('error' in result) return result
  revalidatePath(`/products/${productSlug}`)
  return result
}

export async function revokeProductAccessGrantAction(grantId: string, productSlug: string) {
  const authUser = await requireUser()
  const { revokeProductAccess } = await import('@/lib/db/product-access')
  const ok = await revokeProductAccess(grantId, { id: authUser.id, kind: 'user' })
  if (!ok) return { error: 'Could not revoke access.' }
  revalidatePath(`/products/${productSlug}`)
  return {}
}
