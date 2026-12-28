import { describe, expect, it } from 'vitest'
import { deletedReceipt } from '@/lib/capability-receipt'

const full = 'WI: Bulk export · Plan: Export · API v2 (v2.0.0)'
const linked = { workItemId: 'w', codePlanId: 'p', codePlanTitle: 'Export', releaseId: 'r' }

describe('deletedReceipt', () => {
  it('stays quiet while everything named is linked', () => {
    expect(deletedReceipt({ ...linked, originSummary: full })).toBeNull()
    expect(deletedReceipt({ ...linked, releaseId: undefined, originSummary: 'WI: Bulk export · Plan: Export' })).toBeNull()
    expect(deletedReceipt({ workItemId: 'w', originSummary: 'WI: Bulk export' })).toBeNull()
  })

  it('shows the text once the item, plan or release is deleted', () => {
    expect(deletedReceipt({ ...linked, workItemId: undefined, originSummary: full })).toBe(full)
    expect(deletedReceipt({ workItemId: 'w', originSummary: full })).toBe(full)
    expect(deletedReceipt({ ...linked, releaseId: undefined, originSummary: full })).toBe(full)
  })

  it('has nothing to show when no text was stored', () => {
    expect(deletedReceipt({ originSummary: '' })).toBeNull()
  })
})
