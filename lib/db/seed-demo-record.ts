// The platform product's record for the demo: what each asset does, how it got
// there and what is open on it. The Wiki is built from exactly this.
import { and, eq } from 'drizzle-orm'
import { db } from './index'
import { graduateWorkItem } from './mutations'
import { assetCapabilities, assetCapabilityDeliveries, assets, workItemCodePlans, workItems } from './schema'
import type { WorkItemSeverity, WorkItemStatus, WorkItemType } from '@/lib/types'

type Open = { title: string; type: WorkItemType; severity: WorkItemSeverity; status?: WorkItemStatus; tags?: string[]; plan?: 'ai' | 'collab' | 'uiLib' }
type Feature = {
  title: string
  description: string
  area: string
  /** Oldest first: the first one introduced the feature, the others improved it. */
  delivered: [title: string, date: string, type?: WorkItemType][]
  open?: Open[]
}

const RECORD: Record<string, { features?: Feature[]; open?: (Open & { area?: string })[] }> = {
  'Web Application': {
    features: [
      {
        title: 'Plan editor', area: 'editor',
        description: 'Write a plan with its tasks, target assets and linked specs on one page. Changes save as you type.',
        delivered: [
          ['Edit a plan and its tasks on one page', '2026-01-14'],
          ['Drag tasks into order', '2026-02-06', 'enhancement'],
          ['Save drafts while typing', '2026-03-18', 'enhancement'],
          ['Pasted lists become tasks', '2026-04-22', 'enhancement'],
        ],
        open: [
          { title: 'Undo loses the last edit after a reconnect', type: 'bug', severity: 'high', plan: 'collab' },
          { title: 'Show who else is editing a task', type: 'feature', severity: 'medium', status: 'in_progress', plan: 'collab' },
          { title: 'Editor state lives in one 1,900-line component', type: 'tech_debt', severity: 'high' },
          { title: 'Slash commands for inserting assets and specs', type: 'enhancement', severity: 'low' },
        ],
      },
      {
        title: 'Boards and timelines', area: 'views',
        description: 'See the same plans as a board, a list or a timeline, and save the filters you use often.',
        delivered: [
          ['Board view for plans', '2026-01-28'],
          ['Timeline with dependencies', '2026-03-04', 'enhancement'],
          ['Saved filters', '2026-04-10', 'enhancement'],
        ],
        open: [
          { title: 'Timeline drops plans without an end date', type: 'bug', severity: 'medium' },
          { title: 'Board columns are hard to tell apart in dark mode', type: 'ux', severity: 'low' },
        ],
      },
      {
        title: 'Workspace dashboard', area: 'dashboard',
        description: 'What shipped, what is late and where the tech debt sits, across every product you can see.',
        delivered: [
          ['Dashboard of active plans and health', '2026-02-18'],
          ['Tech debt by asset', '2026-04-02', 'enhancement'],
        ],
        open: [{ title: 'Let teams pin their own dashboard cards', type: 'feature', severity: 'low', status: 'planned' }],
      },
      {
        title: 'Guided setup', area: 'onboarding',
        description: 'Takes a new workspace from an empty product to its first plan in a few minutes.',
        delivered: [['First-run checklist', '2026-03-26']],
        open: [{ title: 'Setup skips the repository step for invited members', type: 'ux', severity: 'medium' }],
      },
    ],
    open: [
      { title: 'Plan menu cannot be reached with the keyboard', type: 'ux', severity: 'high', tags: ['accessibility'] },
      { title: 'Status colours fail contrast checks', type: 'ux', severity: 'medium', tags: ['accessibility'] },
      { title: 'Screen readers announce every autosave', type: 'bug', severity: 'medium', tags: ['accessibility'] },
    ],
  },
  'Plan Engine': {
    features: [
      {
        title: 'Task scheduling', area: 'orchestrator.ts',
        description: 'Orders tasks by their dependencies and works out what can run in parallel.',
        delivered: [
          ['Order tasks by dependency', '2026-01-20'],
          ['Catch circular dependencies before a plan starts', '2026-02-24', 'enhancement'],
        ],
        open: [{ title: 'Rescheduling a large plan blocks the queue', type: 'bug', severity: 'critical', status: 'in_progress', plan: 'ai' }],
      },
      {
        title: 'Plan templates', area: 'templates',
        description: 'Start a plan from a template with its tasks, owners and checks already filled in.',
        delivered: [['Create a plan from a template', '2026-02-12'], ['Share templates across products', '2026-04-15', 'enhancement']],
        open: [{ title: 'Version templates so old plans keep their steps', type: 'feature', severity: 'medium' }],
      },
      {
        title: 'Progress roll-up', area: 'rollup',
        description: 'Keeps the progress of plans, releases and products in step with their tasks.',
        delivered: [['Roll task progress up to plans and releases', '2026-03-09']],
      },
    ],
  },
  'Auth Service': {
    features: [
      {
        title: 'Passkeys', area: 'webauthn',
        description: 'Sign in with a passkey instead of a password, on any device that supports one.',
        delivered: [['Sign in with a passkey', '2026-04-08']],
      },
      {
        title: 'Workspace roles', area: 'roles',
        description: 'Owners, admins and members, with access set per product.',
        delivered: [['Roles per workspace', '2026-01-16'], ['Access per product', '2026-03-30', 'enhancement']],
        open: [{ title: 'Role changes take up to an hour to apply', type: 'bug', severity: 'high' }],
      },
    ],
  },
  'Search & Indexing': {
    features: [
      {
        title: 'Live indexing', area: 'indexer',
        description: 'New and renamed plans, tasks and assets can be found within seconds.',
        delivered: [['Index changes as they happen', '2026-02-20']],
        open: [
          { title: 'Deleted tasks stay in results until the nightly rebuild', type: 'bug', severity: 'medium' },
          { title: 'Indexer retries without a limit', type: 'tech_debt', severity: 'medium' },
        ],
      },
    ],
  },
  'UI Component Library': {
    features: [
      {
        title: 'Form controls', area: 'forms/',
        description: 'Inputs, selects and date pickers that share one validation model.',
        delivered: [['Form controls with shared validation', '2026-02-26']],
        open: [{ title: 'Date picker ignores the workspace week start', type: 'bug', severity: 'low', plan: 'uiLib' }],
      },
      {
        title: 'Theming', area: 'tokens/',
        description: 'Light and dark themes from one set of design tokens.',
        delivered: [['Design tokens for light and dark', '2026-04-04']],
        open: [{ title: 'Hard-coded colours in 14 components', type: 'tech_debt', severity: 'medium', status: 'in_progress', plan: 'uiLib' }],
      },
    ],
  },
  'Stripe Billing': {
    features: [
      {
        title: 'Subscriptions', area: 'subscriptions',
        description: 'Monthly and yearly plans per seat, with changes billed to the day.',
        delivered: [['Per-seat subscriptions', '2026-01-30'], ['Yearly billing', '2026-04-18', 'enhancement']],
        open: [{ title: 'Seat count lags after removing members', type: 'bug', severity: 'high' }],
      },
    ],
  },
  'PostgreSQL Primary': {
    open: [{ title: 'Audit table has no partitions', type: 'tech_debt', severity: 'high', area: 'audit_log' }],
  },
}

export async function seedDemoRecord(o: {
  productId: string
  reporterId: string
  plans: Record<NonNullable<Open['plan']>, string>
}) {
  const ids = new Map((await db.select().from(assets).where(eq(assets.productId, o.productId))).map((a) => [a.name, a.id]))
  const actor = { id: o.reporterId, kind: 'user' as const }

  async function ensureItem(assetId: string, values: { title: string; type: WorkItemType; severity: WorkItemSeverity; status: WorkItemStatus; area?: string; tags?: string[]; date: Date }) {
    const { date, tags = [], ...rest } = values
    const [found] = await db.select({ id: workItems.id }).from(workItems).where(and(eq(workItems.productId, o.productId), eq(workItems.title, values.title)))
    if (found) return found.id
    const [row] = await db.insert(workItems).values({
      ...rest, tags, productId: o.productId, assetId, reporterId: o.reporterId, ownerId: o.reporterId, createdById: o.reporterId, createdByKind: 'user',
      createdAt: date, updatedAt: date,
    }).returning()
    return row.id
  }

  let count = 0
  let day = 0
  for (const [assetName, record] of Object.entries(RECORD)) {
    const assetId = ids.get(assetName)!
    const addOpen = async (open: (Open & { area?: string })[] = [], area?: string) => {
      for (const { plan, status = 'open', ...item } of open) {
        const id = await ensureItem(assetId, { area, ...item, status, date: new Date(Date.UTC(2026, 3, 20 + (day++ % 25))) })
        if (plan) await db.insert(workItemCodePlans).values({ workItemId: id, codePlanId: o.plans[plan] }).onConflictDoNothing()
      }
    }
    for (const f of record.features ?? []) {
      let capabilityId: string | undefined
      for (const [title, day, type = 'feature'] of f.delivered) {
        const date = new Date(day)
        const itemId = await ensureItem(assetId, { title, type, severity: 'medium', status: 'resolved', area: f.area, date })
        const result = await graduateWorkItem(itemId, undefined, actor, { capabilityId, summary: title })
        if ('error' in result) throw new Error(result.error)
        if (!result.existed) {
          await db.update(assetCapabilityDeliveries).set({ createdAt: date }).where(eq(assetCapabilityDeliveries.id, result.delivery.id))
          if (!capabilityId)
            await db.update(assetCapabilities).set({ title: f.title, description: f.description, area: f.area, createdAt: date, updatedAt: date, verifiedAt: date })
              .where(eq(assetCapabilities.id, result.capability.id))
        }
        capabilityId = result.capability.id
      }
      count++
      await addOpen(f.open, f.area)
    }
    await addOpen(record.open)
  }
  return count
}
