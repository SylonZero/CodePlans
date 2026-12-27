import { describe, it, expect } from 'vitest'
import { placeTask, sortTasks } from '@/lib/task-order'

const t = (title: string, createdAt = '2026-10-01T00:00:00Z') => ({ title, createdAt })

describe('plan task order', () => {
  it('sorts numbered titles naturally, ignoring case and leading spaces', () => {
    const titles = ['T10 Docs', 'T2 Domain', 't1 Schema', 'T3 MCP', ' T11 Release']
    expect(sortTasks(titles.map((x) => t(x))).map((x) => x.title)).toEqual(['t1 Schema', 'T2 Domain', 'T3 MCP', 'T10 Docs', ' T11 Release'])
  })
  it('orders phases and unnumbered titles alphabetically', () => {
    expect(sortTasks([t('Phase 10: ship'), t('Phase 9: test'), t('Add tests'), t('Phase 1: plan')]).map((x) => x.title))
      .toEqual(['Add tests', 'Phase 1: plan', 'Phase 9: test', 'Phase 10: ship'])
  })
  it('breaks ties by creation time and leaves the input untouched', () => {
    const input = [t('Same', '2026-10-02T00:00:00Z'), t('Same', '2026-10-01T00:00:00Z')]
    const out = sortTasks(input)
    expect(out.map((x) => x.createdAt)).toEqual(['2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z'])
    expect(input[0].createdAt).toBe('2026-10-02T00:00:00Z')
  })
})

describe('positions', () => {
  it('puts positioned tasks first, by position, and the rest after in title order', () => {
    const at = (title: string, position: number | null) => ({ title, position, createdAt: '2026-01-01T00:00:00Z' })
    expect(sortTasks([at('T10', null), at('Last', 3), at('T2', null), at('First', 0.5)]).map((x) => x.title))
      .toEqual(['First', 'Last', 'T2', 'T10'])
  })

  it('breaks equal positions by age', () => {
    const at = (title: string, createdAt: string) => ({ title, position: 1, createdAt })
    expect(sortTasks([at('A', '2026-01-02T00:00:00Z'), at('B', '2026-01-01T00:00:00Z')]).map((x) => x.title)).toEqual(['B', 'A'])
  })

  const group = (...positions: (number | null)[]) => positions.map((position, i) => ({ id: `t${i}`, position }))

  it('moves only the placed task when there is room', () => {
    expect(placeTask([], undefined)).toEqual({ position: 1, renumbered: [] })
    expect(placeTask(group(1, 2), undefined)).toEqual({ position: 3, renumbered: [] })
    expect(placeTask(group(1, 2), null)).toEqual({ position: 0, renumbered: [] })
    expect(placeTask(group(1, 2), 't0')).toEqual({ position: 1.5, renumbered: [] })
  })

  it('numbers a group that has no complete order yet', () => {
    expect(placeTask(group(null, null), 't0')).toEqual({ position: 2, renumbered: [{ id: 't0', position: 1 }, { id: 't1', position: 3 }] })
    expect(placeTask(group(4, null), undefined)).toEqual({ position: 3, renumbered: [{ id: 't0', position: 1 }, { id: 't1', position: 2 }] })
  })

  it('renumbers once a gap cannot be split any further', () => {
    let tasks = group(1, 2)
    let renumberings = 0
    for (let i = 0; i < 200; i++) {
      const { position, renumbered } = placeTask(tasks, 't0')
      if (renumbered.length) renumberings++
      const moved = new Map(renumbered.map((r) => [r.id, r.position]))
      tasks = tasks.map((x) => ({ ...x, position: moved.get(x.id) ?? x.position }))
      tasks.splice(1, 0, { id: `new${i}`, position })
      expect(tasks.map((x) => x.position)).toEqual([...tasks.map((x) => x.position!)].sort((a, b) => a - b))
      expect(new Set(tasks.map((x) => x.position)).size).toBe(tasks.length)
    }
    expect(renumberings).toBeGreaterThan(0)
    expect(tasks[1].id).toBe('new199')
  })

  it('refuses to place a task after one that is not in the list', () => {
    expect(() => placeTask(group(1), 'nope')).toThrow('not in the same list')
  })
})
