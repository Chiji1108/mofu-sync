import type { Definition } from '@mofu-sync/client'
import type { Reader } from './request.ts'

/** One actor with outstanding work or an unresolved decision. */
export type ActorDelivery = {
  kind: string
  id: string
  writes: number
  uploads: number
  failures: number
  rejectedUploads: number
  needsSync: boolean
}
export type DeliverySummary = Omit<ActorDelivery, 'kind' | 'id'> & { actors: ActorDelivery[] }
export type SyncAttempt = { actor: ActorDelivery; error?: unknown }

export function emptyDelivery(): DeliverySummary {
  return { actors: [], writes: 0, uploads: 0, failures: 0, rejectedUploads: 0, needsSync: false }
}

// Keep this read in sync with the native SQLite resource.
const statement = `
WITH queued(actor, writes, uploads, failures, rejected) AS (
  SELECT actor, count(*), 0, 0, 0 FROM mofu_outbox GROUP BY actor
  UNION ALL
  SELECT actor, 0, sum(state = 'unsent'), 0, sum(state <> 'unsent')
    FROM mofu_files WHERE made AND state <> 'stored' GROUP BY actor
  UNION ALL
  SELECT outcome ->> 'actor', 0, 0, count(*), 0 FROM mofu_outcomes GROUP BY outcome ->> 'actor'
), filter(name) AS (VALUES (?))
SELECT substr(actor, 1, instr(actor, '/') - 1) AS kind,
       substr(actor, instr(actor, '/') + 1) AS id,
       sum(writes) AS writes, sum(uploads) AS uploads,
       sum(failures) AS failures, sum(rejected) AS rejected
FROM queued, filter
WHERE filter.name IS NULL OR actor = filter.name
GROUP BY actor ORDER BY actor
`

export async function summary<D extends Definition>(reader: Reader<D>, filter: string | null): Promise<DeliverySummary> {
  const rows = await reader.metadata(['mofu_outbox', 'mofu_outcomes', 'mofu_files'], statement, [filter])
  const total = emptyDelivery()
  for (const row of rows) {
    const writes = Number(row.writes)
    const uploads = Number(row.uploads)
    const failures = Number(row.failures)
    const rejectedUploads = Number(row.rejected)
    const needsSync = writes > 0 || uploads > 0
    total.actors.push({ kind: String(row.kind), id: String(row.id), writes, uploads, failures, rejectedUploads, needsSync })
    total.writes += writes
    total.uploads += uploads
    total.failures += failures
    total.rejectedUploads += rejectedUploads
    total.needsSync ||= needsSync
  }
  return total
}
