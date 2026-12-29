const PAGE_SIZE = 100
/** Pages read per sync run, so one run stays short on a large repository. */
const MAX_PAGES = 10

/**
 * Read what changed since a point in time, least recently updated first, from
 * a tracker that lists 100 entries at a time (GitHub, GitLab).
 *
 * Each page asks for entries from the last one's update time on, instead of
 * for the next page number: an entry edited while we read moves to the end,
 * which would shift the numbered pages and hide one entry. Both trackers
 * include entries updated at exactly the given time, so nothing falls between
 * two pages. When a whole page shares one time, page numbers get us past it.
 *
 * `resumeFrom` is set when the run stopped at its limit. Reading again from
 * there picks up the rest.
 */
export async function readChanges<T extends { updated_at: string }>(
  since: Date | undefined,
  idOf: (entry: T) => number,
  fetchPage: (since: Date | undefined, page: number) => Promise<T[]>,
): Promise<{ entries: T[]; resumeFrom?: Date }> {
  const entries = new Map<number, T>()
  let from = since
  let page = 1
  for (let read = 1; ; read++) {
    const batch = await fetchPage(from, page)
    for (const entry of batch) entries.set(idOf(entry), entry)
    if (batch.length < PAGE_SIZE) return { entries: [...entries.values()] }

    const reached = wholeSecond(batch[batch.length - 1].updated_at)
    if (from && reached <= from) {
      page += 1
      continue // stopping here would resume at the same place forever
    }
    from = reached
    page = 1
    if (read >= MAX_PAGES) return { entries: [...entries.values()], resumeFrom: from }
  }
}

/** Rounded down, because SQLite keeps timestamps to the second. */
function wholeSecond(iso: string): Date {
  return new Date(Math.floor(Date.parse(iso) / 1000) * 1000)
}
