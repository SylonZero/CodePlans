'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import type { CloseOutRecord, OpenLinkedWorkItem } from '@/lib/db/close-out'
import type { CloseOutInput } from '@/app/(dashboard)/actions'
import { CloseOutWorkItems, defaultCloseOutSelection } from '@/components/close-out-work-items'
import { choiceProblem, defaultRecordChoice, RecordChangesSection, toRecordChange, UnfinishedSpecs, type RecordChoice } from '@/components/record-changes'

export const EMPTY_CLOSE_OUT_RECORD: CloseOutRecord = { items: [], capabilities: {}, unfinishedSpecs: [] }

/** What the complete and ship dialogs ask for, and what they submit. */
export function useCloseOut(openWorkItems: OpenLinkedWorkItem[], record: CloseOutRecord, scope: 'plan' | 'release') {
  const [toResolve, setToResolve] = useState<string[]>([])
  const [choices, setChoices] = useState<Record<string, RecordChoice>>({})
  const capabilitiesOf = (assetId?: string) => (assetId ? record.capabilities[assetId] ?? [] : [])

  // An item can only be recorded once it is delivered: resolved already, or ticked here.
  const delivered = record.items.filter((i) => i.resolved || toResolve.includes(i.id))
  const decidable = delivered.filter((i) => i.assetId && !i.groupedProposal && choices[i.id])

  return {
    /** Something to decide or know before finishing. */
    needed: openWorkItems.length > 0 || record.unfinishedSpecs.length > 0 || record.items.some((i) => i.resolved),
    start() {
      setToResolve(defaultCloseOutSelection(openWorkItems))
      setChoices(Object.fromEntries(record.items.map((i) => [i.id, defaultRecordChoice(i, capabilitiesOf(i.assetId))])))
    },
    toResolve,
    incomplete: decidable.some((i) => choiceProblem(i, choices[i.id]) !== null),
    input: (): CloseOutInput => ({
      resolveWorkItemIds: toResolve,
      recordChanges: decidable.flatMap((i) => toRecordChange(i, choices[i.id], capabilitiesOf(i.assetId)) ?? []),
    }),
    fields: (
      <>
        <CloseOutWorkItems items={openWorkItems} selected={toResolve} onChange={setToResolve} scope={scope} />
        <RecordChangesSection items={delivered} capabilities={record.capabilities} choices={choices}
          onChange={(id, choice) => setChoices((all) => ({ ...all, [id]: choice }))} />
        <UnfinishedSpecs specs={record.unfinishedSpecs} />
      </>
    ),
  }
}

/** Say what closing did, and what it couldn't record. */
export function closeOutToasts(res: { resolved: number; recorded: number; recordErrors: string[] }) {
  const done = [
    res.resolved && `Resolved ${res.resolved} work item${res.resolved === 1 ? '' : 's'}`,
    res.recorded && `${res.resolved ? 'saved' : 'Saved'} ${res.recorded} record change${res.recorded === 1 ? '' : 's'}`,
  ].filter(Boolean)
  if (done.length) toast.success(done.join(' and '))
  for (const error of res.recordErrors) toast.error(`Not recorded: ${error}`)
}
