/** The API key an agent request arrived on. Name and prefix are copied onto what it writes. */
export type ApiKeyRef = { id: string; name: string; prefix: string }
/**
 * Callers pass the authenticated actor, never a client-supplied user ID.
 * `key` is set by the MCP route for agent actions so the review path can
 * record which key carried them.
 */
export type ArtifactActor = { id: string; kind?: 'user' | 'agent'; key?: ApiKeyRef }

/** Audit payload fields saying how an action arrived (review path). */
export function viaPayload(actor: ArtifactActor) {
  const via = actor.kind ?? 'user'
  return via === 'agent'
    ? { via, viaKeyId: actor.key?.id ?? null, viaKeyName: actor.key?.name ?? null, viaKeyPrefix: actor.key?.prefix ?? null }
    : { via }
}
export function editedBy(actor?: ArtifactActor) {
  return {
    updatedById: actor?.id ?? null,
    updatedByKind: actor ? (actor.kind ?? 'user') : null,
  }
}
export function createdBy(actor?: ArtifactActor) {
  return {
    createdById: actor?.id ?? null,
    createdByKind: actor ? (actor.kind ?? 'user') : null,
    ...editedBy(actor),
  }
}
