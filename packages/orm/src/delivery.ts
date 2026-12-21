import type { Definition, Failure } from '@mofu-sync/client'
import type { Reader } from './request.ts'
import type { AnyTable, RowKey, SQLValue } from './table.ts'

/** One failed operation. Ids are local to the file. The submitted values
 * are available through onFailedChange for application-specific recovery. */
export type DeliveryIssue = {
  id: number
  actor: string
  table: string
  change: 'insert' | 'update' | 'delete'
  key: Record<string, string | number>
  failure: Failure
}

/** Unresolved issues and the current row's confirmation are independent. */
export type RecordStatus = {
  pending: number
  arrival: number | null
  isConfirmed: boolean
  failures: DeliveryIssue[]
}
type Outcome = Omit<DeliveryIssue, 'failure' | 'id'> & {
  outcome: { kind: 'rejected' | 'gone' | 'removed' | 'reset'; reason?: string }
}

export function issue(id: number, value: string): DeliveryIssue {
  const { actor, table, change, key, outcome } = JSON.parse(value) as Outcome
  const failure: Failure =
    outcome.kind === 'rejected'
      ? { kind: 'rejected', reason: outcome.reason ?? '' }
      : { kind: ({ gone: 'rowDeleted', removed: 'unknown', reset: 'notSent' } as const)[outcome.kind] }
  return { id, actor, table, change, key, failure }
}

type Actor<D extends Definition> = D['manifest']['actor']
export type RecordKey<T extends AnyTable, D extends Definition> = string extends Actor<D> ? RowKey<T> : Omit<RowKey<T>, Actor<D>>

export async function status<D extends Definition, T extends AnyTable>(
  reader: Reader<D>,
  actor: string,
  table: T,
  key: RecordKey<T, D>,
): Promise<RecordStatus> {
  const fields = table.spec.key.filter((k) => k !== table.spec.sync?.actor)
  if (!fields.length || fields.length !== Object.keys(key).length || fields.some((k) => !Object.hasOwn(key, k)))
    throw new Error('Expected the complete key without the actor column')
  // Keep SQLite's representation of integers and reals, even on drivers
  // which bind all JS numbers as doubles.
  const values: SQLValue[] = []
  const encoded = fields
    .map((name) => {
      const raw = table.fields({ [name]: (key as Record<string, unknown>)[name] })[0]!
      const column = table.spec.columns.find((c) => c.name === name)!
      values.push(raw.value)
      const type = column.kind === 'integer' ? 'INTEGER' : column.kind === 'real' ? 'REAL' : 'TEXT'
      return 'quote(CAST(? AS ' + type + '))'
    })
    .join(" || ',' || ")
  const prefix = 'WITH wanted(actor,tbl,k) AS (SELECT ?,?,' + encoded + ') '
  const record = await reader.metadata(
    ['mofu_rows', 'mofu_outbox'],
    prefix +
      'SELECT (SELECT count(*) FROM mofu_outbox o WHERE o.actor=w.actor AND o."table"=w.tbl AND o."key"=w.k) AS pending,' +
      ' (SELECT arrival FROM mofu_rows r WHERE r.actor=w.actor AND r."table"=w.tbl AND r."key"=w.k) AS arrival FROM wanted w',
    [actor, table.name, ...values],
  )
  const failures = await reader.metadata(
    ['mofu_outcomes'],
    "SELECT id,outcome FROM mofu_outcomes WHERE outcome ->> 'actor'=? AND outcome ->> 'table'=? AND " +
      fields.map(() => 'json_extract(outcome,?) IS ?').join(' AND ') +
      ' ORDER BY id',
    [actor, table.name, ...fields.flatMap((k, i) => ['$.key.' + k, values[i]!])],
  )
  const { pending, arrival } = record[0] as { pending: number; arrival: number | null }
  return {
    pending,
    arrival,
    isConfirmed: pending === 0 && arrival !== null,
    failures: failures.map((r) => issue(Number(r.id), String(r.outcome))),
  }
}
