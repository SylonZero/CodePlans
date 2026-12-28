/**
 * Speakable text for voice clients: one plain sentence per row, with no
 * markdown, URLs or ids, short enough to say in one breath.
 */

/** Strip markdown and URLs, collapse whitespace, end with a period, cap at `maxWords` words. */
export function speakable(text: string, maxWords = 20): string {
  const plain = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[`*_#>|~[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  const words = plain.split(' ')
  let out = words.length > maxWords ? words.slice(0, maxWords).join(' ').replace(/[,;:]+$/, '') : plain
  if (!/[.!?]$/.test(out)) out += '.'
  return out
}

export type QueueHeadlineInput = {
  subjectType: 'spec' | 'code_plan'
  title: string
  version: number
  section: string
  verb: string
  why: string[]
}

/** One spoken line for a review queue row, built from the fields the queue already computes. */
export function queueHeadline(r: QueueHeadlineInput): string {
  const noun = r.subjectType === 'spec' ? 'spec' : 'plan'
  const base = `${r.title} ${noun}, version ${r.version}`
  const verb = r.verb.toLowerCase()
  switch (r.section) {
    case 'blocking':
      return r.why.includes('overdue')
        ? speakable(`${base} is overdue for your ${verb}`)
        : speakable(`${base} needs your ${verb}; it is blocking activation`)
    case 'look_again':
      return speakable(`${base} changed since you decided; look again`)
    case 'catch_up':
      return speakable(`${base} is in flight or delivered with no approval; ${verb}`)
    case 'requested':
      return speakable(`${base} was sent to you for review${r.why.includes('required') ? '; your decision is required' : ''}`)
    case 'unrequested':
      return speakable(`${base} has no review yet; ${verb}`)
    case 'optional':
      return speakable(`${base} is an optional review for you`)
    default:
      return speakable(`${base}: ${verb}`)
  }
}

export type InboxHeadlineInput = {
  kind: 'review' | 'changes_requested' | 'notification' | 'triage' | 'evidence_gap' | 'overdue_task' | 'record_proposals'
  verb: string
  title: string
  detail?: string
  section?: string
}

const VERB_PHRASE: Record<string, string> = {
  Reply: 'reply', Read: 'read it', 'Pick up': 'pick it up', 'Re-review': 're-review it',
  Acknowledge: 'acknowledge it', Open: 'open it',
}

/** One spoken line for a My Work item. */
export function inboxHeadline(i: InboxHeadlineInput): string {
  const verb = i.verb.toLowerCase()
  switch (i.kind) {
    case 'review': {
      const noun = i.detail?.startsWith('Spec') ? ' spec' : i.detail?.startsWith('Plan') ? ' plan' : ''
      return i.section === 'blocking'
        ? speakable(`${i.title}${noun} needs your ${verb}; it is blocking`)
        : speakable(`${i.title}${noun} needs your ${verb}`)
    }
    case 'changes_requested':
      return speakable(`Changes were requested on ${i.title}; address the feedback`)
    case 'notification':
      return speakable(`${i.title}; ${VERB_PHRASE[i.verb] ?? verb}`)
    case 'triage': {
      const [, severity, , ...rest] = (i.detail ?? '').split(' · ')
      const asset = rest.length ? ` in ${rest[0]}` : ''
      return speakable(`${i.title} needs triage; it is an unowned ${severity ?? ''} work item${asset}`)
    }
    case 'record_proposals':
      return speakable(`${i.title} has ${i.detail ?? 'proposed changes to its record'}; decide on them`)
    case 'evidence_gap':
      return speakable(`${i.title}; ${verb}`)
    case 'overdue_task': {
      const due = i.detail?.split(' · ').find((p) => p.startsWith('due '))
      return speakable(`${i.title} is overdue${due ? `, ${due}` : ''}`)
    }
    default:
      return speakable(`${i.title}; ${verb}`)
  }
}
