# @mofu-sync/derived

Keep summaries inside a Durable Object and sync them like ordinary rows. Start with a generated server model and declare the output
table as server-owned. Register the result of `derived` in the actor’s `writers` array. The writer runs before the application’s
`onChange` callback.

| Rule | Typical use | Inputs |
| --- | --- | --- |
| `aggregate` | Reaction counts or the latest message per channel | `from`, `into`, `groupBy`, `values`, `first` |
| `top` | Three most recent messages per channel | `groupBy`, `orderBy`, `limit`, `columns` |
| `materialize` | A private summary for each member | `touched`, `row`, `visibility`, `all` |

See [the Workspace writer](../../examples/workspace/server/workspace.ts) for unread counts and
[the executable rules](test/app.ts) for grouping, top rows and visibility.

## Visibility and updates

Aggregate and top rules normally consider rows visible to everyone. Treat opt-in counting of hidden rows as a deliberate disclosure.
A child projection must follow the same parent because cascade deletion does not produce a separate event for each child.
For private summaries use `isVisibleTo` in the source query and `visibleTo` on the result. A copy to a user actor performs its own
access check before sending the snapshot.

An edit that changes groups can affect both the old and new keys. Each touched key is recomputed from the current rows.
A materialization can optimize insertion with `added`. It must produce the same answer as a complete recomputation.
Late events always recompute the whole key. Index the fields used in filters, grouping and ordering.

## Checking and repairing

Call `rules.check(this.mofu)` in tests to compare stored rows, values and visibility with a fresh calculation.
Use `rules.rebuild(this.mofu)` after adding a rule, changing its logic or backfilling existing data. It writes only differences.
Include every possible key in `all`. A missing dependency in `touched` can otherwise leave stale results until a rebuild.

A thrown rule stops the current writer pass. The actor keeps the events for ordered retry, so changes made during a failure can be
processed after the fix. A result too large to store may be missing. Inspect the error handler, correct the rule or data and run
a rebuild. Derived tables are for views of authoritative rows. Keep admission checks and hard constraints in synchronous write policies.
