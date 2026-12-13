import { describe, it, expect } from 'vitest'
import { dueState, effortOf, orderQueue, rankScore, rankWhy, sectionFor, type RankFactors } from '@/lib/review-rank'

const base: RankFactors = { blocks: 0, lastDecision: false, due: null, delivery: 'not_started', required: true, drift: 0, severity: null, ageDays: 1 }
const score = (f: Partial<RankFactors>) => rankScore({ ...base, ...f })

describe('review rank', () => {
  it('orders by factor strength: blocking, last decision, due, changeability, required, drift, severity, age', () => {
    expect(score({ blocks: 1 })).toBeGreaterThan(score({ lastDecision: true, due: 'overdue', delivery: 'in_flight', drift: 9, severity: 'critical', ageDays: 900 }))
    expect(score({ blocks: 3 })).toBeGreaterThan(score({ blocks: 2 }))
    expect(score({ lastDecision: true })).toBeGreaterThan(score({ due: 'overdue', delivery: 'in_flight' }))
    expect(score({ due: 'overdue' })).toBeGreaterThan(score({ due: 'soon' }))
    expect(score({ due: 'soon' })).toBeGreaterThan(score({ delivery: 'in_flight' }))
    expect(score({ delivery: 'in_flight' })).toBeGreaterThan(score({ delivery: 'not_started' }))
    expect(score({ delivery: 'not_started' })).toBeGreaterThan(score({ delivery: 'delivered', drift: 9 }))
    expect(score({ required: true })).toBeGreaterThan(score({ required: false, drift: 9 }))
    expect(score({ drift: 2 })).toBeGreaterThan(score({ drift: 1, severity: 'critical' }))
    expect(score({ severity: 'high' })).toBeGreaterThan(score({ severity: 'low', ageDays: 9000 }))
    expect(score({ ageDays: 10 })).toBeGreaterThan(score({ ageDays: 2 }))
  })

  it('explains the rank in words', () => {
    expect(rankWhy({ ...base, blocks: 2, lastDecision: true, due: 'overdue', delivery: 'in_flight', drift: 1, severity: 'high', ageDays: 9 }))
      .toEqual(['blocks 2 plans and tasks', 'last required reviewer', 'overdue', 'work in flight', 'required', '1 version changed', 'high work item linked', 'waiting 9 days'])
    expect(rankWhy({ ...base, delivery: 'delivered', required: false })).toEqual(['already delivered', 'optional'])
  })

  it('works out due dates and effort', () => {
    expect(dueState('2026-12-01', '2026-12-13')).toBe('overdue')
    expect(dueState('2026-12-16', '2026-12-13')).toBe('soon')
    expect(dueState('2026-12-20', '2026-12-13')).toBeNull()
    expect(effortOf({ bodyLength: 800, linkedSpecs: 0, versionsBehind: null })).toBe('small')
    expect(effortOf({ bodyLength: 8_000, linkedSpecs: 0, versionsBehind: 0 })).toBe('medium')
    expect(effortOf({ bodyLength: 800, linkedSpecs: 0, versionsBehind: 5 })).toBe('large')
  })

  it('puts each item in the first matching section', () => {
    const f = { participant: true, required: true, pending: true, outdated: false, staleApproval: false, lastDecision: false, gatedBlocks: 0, overdue: false, approvedNow: false, delivery: 'not_started' as const, hasReview: true }
    expect(sectionFor({ ...f, lastDecision: true, gatedBlocks: 2 })).toBe('blocking')
    expect(sectionFor({ ...f, overdue: true, outdated: true })).toBe('blocking')
    expect(sectionFor({ ...f, outdated: true, delivery: 'delivered' })).toBe('look_again')
    expect(sectionFor({ ...f, participant: false, staleApproval: true, hasReview: false })).toBe('look_again')
    expect(sectionFor({ ...f, delivery: 'in_flight' })).toBe('catch_up')
    expect(sectionFor(f)).toBe('requested')
    expect(sectionFor({ ...f, participant: false, required: false, pending: false, hasReview: false })).toBe('unrequested')
    expect(sectionFor({ ...f, required: false })).toBe('optional')
  })

  it('bundles a plan with its queued specs, specs first, at the best member rank; a shared spec is listed once', () => {
    const item = (subjectType: 'spec' | 'code_plan', id: string, s: number) => ({ key: `${subjectType}:${id}`, subjectType, subjectId: id, score: s })
    const ordered = orderQueue([
      item('spec', 'lonely', 50), item('code_plan', 'p1', 10), item('spec', 's1', 90), item('spec', 'shared', 20),
      item('code_plan', 'p2', 5), item('spec', 's2', 1),
    ], new Map([['p1', ['s1', 'shared']], ['p2', ['shared', 's2']]]))
    expect(ordered.map((r) => [r.subjectId, r.bundleId, r.rank])).toEqual([
      ['s1', 'bundle:p1', 1], ['shared', 'bundle:p1', 2], ['p1', 'bundle:p1', 3],
      ['lonely', null, 4],
      ['s2', 'bundle:p2', 5], ['p2', 'bundle:p2', 6],
    ])
    expect(ordered.find((r) => r.subjectId === 'shared')!.alsoInBundles).toEqual(['bundle:p2'])
  })
})
