/**
 * A delivery's stored receipt text, when it names something that can no longer
 * be linked because the row was deleted. Null while the links say it all.
 */
export function deletedReceipt(d: {
  originSummary: string
  workItemId?: string
  codePlanId?: string
  codePlanTitle?: string
  releaseId?: string
}): string | null {
  const text = d.originSummary
  const lost = !d.workItemId
    || (!d.codePlanId && text.includes(' · Plan: '))
    || (!!d.codePlanId && !d.releaseId && !text.endsWith(` · Plan: ${d.codePlanTitle}`))
  return lost && text ? text : null
}
