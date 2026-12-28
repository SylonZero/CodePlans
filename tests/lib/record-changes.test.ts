import { describe, it, expect } from 'vitest'
import { sameCommit } from '@/lib/record-changes'

describe('sameCommit', () => {
  it('matches a short hash with the full one, whatever the order or case', () => {
    expect(sameCommit('1A2B3C4', '1a2b3c4d5e6f')).toBe(true)
    expect(sameCommit('1a2b3c4d5e6f', '1a2b3c4')).toBe(true)
    expect(sameCommit('v1.2', 'v1.2')).toBe(true)
  })

  it('needs seven characters before a prefix counts, and a value on both sides', () => {
    expect(sameCommit('1a2b3c', '1a2b3c4d5e6f')).toBe(false)
    expect(sameCommit('c1', 'c10')).toBe(false)
    expect(sameCommit(undefined, undefined)).toBe(false)
    expect(sameCommit(null, '1a2b3c4')).toBe(false)
  })
})
