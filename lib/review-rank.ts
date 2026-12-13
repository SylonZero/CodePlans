// Ordering for the review queue (get_review_queue and My Work's review
// items). Pure functions over plain facts so the order is easy to test and to
// explain: every rank comes with the reasons that placed it.

export const REVIEW_SECTIONS = ['blocking', 'look_again', 'catch_up', 'requested', 'unrequested', 'optional'] as const
export type ReviewSection = (typeof REVIEW_SECTIONS)[number]

export const SECTION_LABELS: Record<ReviewSection, string> = {
  blocking: 'Blocking others',
  look_again: 'Look again',
  catch_up: 'Catch up (in flight or delivered, not approved)',
  requested: 'Requested of you',
  unrequested: 'Not yet requested',
  optional: 'Optional',
}

export type Delivery = 'not_started' | 'in_flight' | 'delivered'
export type Severity = 'low' | 'medium' | 'high' | 'critical'

export type RankFactors = {
  /** Plans and tasks held up behind this review in a gated product (0 when nothing is gated on it). */
  blocks: number
  /** Every other required reviewer has approved: this decision closes the review. */
  lastDecision: boolean
  due: 'overdue' | 'soon' | null
  delivery: Delivery
  required: boolean
  /** Versions changed since the person's last decision, or since a delivery pinned the spec. */
  drift: number
  severity: Severity | null
  ageDays: number
}

const DELIVERY_WEIGHT: Record<Delivery, number> = { in_flight: 2, not_started: 1, delivered: 0 }
const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 }

/**
 * Higher scores come first. Factors are tiers, strongest first: blocking
 * others (more waiting ranks higher), being the last decision, due date,
 * whether the work can still change (in flight, then not started, then
 * delivered: a delivered item is record keeping), required before optional,
 * drift, linked work severity, then age.
 */
export function rankScore(f: RankFactors): number {
  const tier = (value: number, place: number) => value * 10 ** place
  return tier(f.blocks > 0 ? 1 + Math.min(f.blocks, 98) : 0, 13)
    + tier(f.lastDecision ? 1 : 0, 12)
    + tier(f.due === 'overdue' ? 2 : f.due === 'soon' ? 1 : 0, 11)
    + tier(DELIVERY_WEIGHT[f.delivery], 10)
    + tier(f.required ? 1 : 0, 9)
    + tier(Math.min(Math.max(f.drift, 0), 9), 8)
    + tier(f.severity ? SEVERITY_WEIGHT[f.severity] : 0, 7)
    + Math.min(Math.max(Math.floor(f.ageDays), 0), 9_999_999)
}

/** The factors that placed an item, in words, strongest first. */
export function rankWhy(f: RankFactors): string[] {
  const why: string[] = []
  if (f.blocks > 0) why.push(`blocks ${f.blocks} ${f.blocks === 1 ? 'activation or task' : 'plans and tasks'}`)
  if (f.lastDecision) why.push('last required reviewer')
  if (f.due === 'overdue') why.push('overdue')
  else if (f.due === 'soon') why.push('due within 3 days')
  why.push(f.delivery === 'in_flight' ? 'work in flight' : f.delivery === 'delivered' ? 'already delivered' : 'not started')
  why.push(f.required ? 'required' : 'optional')
  if (f.drift > 0) why.push(`${f.drift} version${f.drift === 1 ? '' : 's'} changed`)
  if (f.severity === 'critical' || f.severity === 'high') why.push(`${f.severity} work item linked`)
  if (f.ageDays >= 7) why.push(`waiting ${Math.floor(f.ageDays)} days`)
  return why
}

export function dueState(dueAt: string | null, today: string): RankFactors['due'] {
  if (!dueAt) return null
  if (dueAt < today) return 'overdue'
  const soon = new Date(Date.parse(today) + 3 * 86_400_000).toISOString().slice(0, 10)
  return dueAt <= soon ? 'soon' : null
}

/** How much reading a review takes: body length, linked specs to read alongside, versions to compare. */
export function effortOf(input: { bodyLength: number; linkedSpecs: number; versionsBehind: number | null }): 'small' | 'medium' | 'large' {
  const behind = input.versionsBehind ?? 0
  if (input.bodyLength > 15_000 || input.linkedSpecs >= 4 || behind >= 4) return 'large'
  if (input.bodyLength <= 3_000 && input.linkedSpecs <= 1 && behind <= 1) return 'small'
  return 'medium'
}

/**
 * The first matching section, in table order. Facts the caller derives:
 * participation, whether the content moved since the person decided, an
 * approval of theirs gone stale, and how far the work has got.
 */
export function sectionFor(f: {
  participant: boolean
  required: boolean
  pending: boolean
  outdated: boolean
  staleApproval: boolean
  lastDecision: boolean
  gatedBlocks: number
  overdue: boolean
  approvedNow: boolean
  delivery: Delivery
  hasReview: boolean
}): ReviewSection {
  if (f.participant && f.pending && ((f.required && f.lastDecision && f.gatedBlocks > 0) || f.overdue)) return 'blocking'
  if ((f.participant && f.outdated) || f.staleApproval) return 'look_again'
  if (!f.approvedNow && f.delivery !== 'not_started') return 'catch_up'
  if (f.participant && f.required) return 'requested'
  if (!f.hasReview) return 'unrequested'
  return 'optional'
}

export type Rankable = { key: string; subjectType: 'spec' | 'code_plan'; subjectId: string; score: number }

/**
 * Order the queue. A code plan and the queued specs it creates or revises
 * travel together when more than one of them is queued: specs first (a
 * plan's review covers its specs), then the plan, at the rank of the bundle's
 * best member. A spec linked to several queued plans sits in the best
 * bundle only; the others reference it.
 */
export function orderQueue<T extends Rankable>(items: T[], planSpecs: Map<string, string[]>): (T & { rank: number; bundleId: string | null; alsoInBundles: string[] })[] {
  const byScore = (a: { score: number; key: string }, b: { score: number; key: string }) => b.score - a.score || a.key.localeCompare(b.key)
  const specs = new Map(items.filter((i) => i.subjectType === 'spec').map((i) => [i.subjectId, i]))
  const plans = items.filter((i) => i.subjectType === 'code_plan')
  const candidates = plans.map((plan) => {
    const members = (planSpecs.get(plan.subjectId) ?? []).map((id) => specs.get(id)).filter((s): s is T => !!s)
    return { plan, members, score: Math.max(plan.score, ...members.map((m) => m.score)), key: plan.key }
  }).filter((b) => b.members.length > 0).sort(byScore)
  const placed = new Map<string, string>()
  const alsoIn = new Map<string, string[]>()
  const units: { score: number; key: string; rows: { item: T; bundleId: string | null }[] }[] = []
  const bundled = new Set<string>()
  for (const b of candidates) {
    const bundleId = `bundle:${b.plan.subjectId}`
    const own = b.members.filter((m) => !placed.has(m.subjectId)).sort(byScore)
    for (const m of b.members) if (placed.has(m.subjectId)) alsoIn.set(m.subjectId, [...(alsoIn.get(m.subjectId) ?? []), bundleId])
    for (const m of own) placed.set(m.subjectId, bundleId)
    units.push({ score: b.score, key: b.key, rows: [...own, b.plan].map((item) => ({ item, bundleId })) })
    bundled.add(b.plan.key)
    for (const m of own) bundled.add(m.key)
  }
  for (const item of items) if (!bundled.has(item.key)) units.push({ score: item.score, key: item.key, rows: [{ item, bundleId: null }] })
  units.sort(byScore)
  return units.flatMap((u) => u.rows).map(({ item, bundleId }, i) => ({ ...item, rank: i + 1, bundleId, alsoInBundles: alsoIn.get(item.subjectId) ?? [] }))
}
