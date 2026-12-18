import type { Value } from '@mofu-sync/definition/messages'

/** What the core asks of a host's SQLite. Everything is synchronous. */
export interface Sql {
  /** Run one statement, and go through its rows as they are read. A statement that gives none is run at once. */
  run(query: string, ...params: (Value | Uint8Array)[]): Iterable<Record<string, Value>>
  /** All or nothing. Inside another it is a savepoint: where it throws, what it did is undone and the outer one goes on. */
  transaction<T>(body: () => T): T
}

export const first = (rows: Iterable<Record<string, Value>>): Record<string, Value> | undefined => {
  let found: Record<string, Value> | undefined
  // To the end, so that the statement is done with.
  for (const row of rows) found ??= row
  return found
}
export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
