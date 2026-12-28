import { ArrowUpRight } from 'lucide-react'
import type { Row } from '@/lib/wiki/atlas'
import { RowIcon } from './icons'

/** One record. Opens it in CodePlans, in a new tab, so the reader keeps their place. */
export function WikiRow({ row }: { row: Row & { version?: number } }) {
  return (
    <a className="wiki-row" href={row.href} target="_blank" rel="noreferrer">
      <RowIcon icon={row.icon} />
      <span className="wiki-row-title">{row.title}</span>
      <span className="wiki-row-chips">
        {row.inProgress && (
          <span className="wiki-chip wiki-chip-on">In progress</span>
        )}
        {row.chip && <span className="wiki-chip">{row.chip}</span>}
      </span>
      <span className="wiki-row-end">
        {row.severity ? (
          <span className={`wiki-severity wiki-severity-${row.severity}`}>
            {row.severity}
          </span>
        ) : row.tasks ? (
          <span
            className="wiki-progress"
            aria-label={`${row.tasks.done} of ${row.tasks.total} tasks done`}
          >
            <u aria-hidden>
              <i
                style={{ width: `${(100 * row.tasks.done) / row.tasks.total}%` }}
              />
            </u>
            {row.tasks.done}/{row.tasks.total}
          </span>
        ) : (
          row.note
        )}
      </span>
      <ArrowUpRight size={13} className="wiki-row-go" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  )
}
