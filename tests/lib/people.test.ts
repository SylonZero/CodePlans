import { describe, expect, it } from 'vitest'
import { withCurrentPerson } from '@/lib/people'

const options = [{ id: 'a', name: 'Ada' }]

describe('withCurrentPerson', () => {
  it('keeps an owner who is no longer offered selectable', () => {
    expect(withCurrentPerson(options, 'n', 'Nia')).toEqual([{ id: 'a', name: 'Ada' }, { id: 'n', name: 'Nia' }])
  })

  it('adds nothing when there is no owner, or they are already offered', () => {
    expect(withCurrentPerson(options, undefined, null)).toBe(options)
    expect(withCurrentPerson(options, 'a', 'Ada')).toBe(options)
  })
})
