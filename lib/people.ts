export type PersonOption = { id: string; name: string }

/**
 * Choices for an owner or assignee picker, keeping the current one selectable
 * by name when they are no longer in the list (they lost access to the product,
 * or left the workspace). Otherwise the picker would look empty.
 */
export function withCurrentPerson(options: PersonOption[], id?: string | null, name?: string | null): PersonOption[] {
  if (!id || !name || options.some((o) => o.id === id)) return options
  return [...options, { id, name }]
}
