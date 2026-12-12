# Syncular

Read: `docs/SPEC.md` (about 11,200 lines; sections 0, 2.1-2.3, 4.5, 4.6,
4.8, 6.2, 6.3.2, 7.1, 7.2 closely), `packages/conformance` (README and
the scenario names in `src/catalog/*.ts`), and the windowing page of its
docs, all in github.com/syncular/syncular at main; and two posts,
syncular.dev/blog/offline-first-writes and /syncular-write-path.

## The write path

- A durable outbox, first in first out, with a commit id the client
  makes. Nothing is joined or reordered once sent.
- Where optimistic values are written into the visible table, a
  before-image per commit is kept, taken and removed in the outbox's own
  transaction.
- An outcome journal (applied, cached, conflict, rejected) written in the
  transaction that removes the commit from the outbox. Unresolved
  conflicts are not dropped silently.
- Writes go through its own mutation call; plain SQL writes are refused.

## Confirmed and pending

- Confirmation is in two steps. The push result takes the commit off the
  send queue. The commit is then kept as an "acknowledged intent" and
  applied again until an authoritative change to the same row arrives
  (or a bootstrap covering it completes). An empty pull does not count.
- A client gets its own commits back in the pull.
- An edit made on top of an own unanswered edit has its base version
  rewritten when the own commit comes back.
- A lost acknowledgement: the same commit id is sent again and the server
  returns the first outcome. Outcomes are dropped by a watermark the
  client sends, not by time.

## Deletes and making again

- Two operations only, upsert and delete. A delete leaves a tombstone on
  the server until the pruning horizon passes it.
- An upsert of a missing row with base version 0 is an explicit insert
  and makes the row again. With no base version and a tombstone, it is
  refused as deleted, even for the client that deleted it.
- No generation. A "delete floor" keeps versions rising across a row's
  lives, so an edit made on an old life has a stale base and conflicts.
- After pruning, delete no longer wins. Stated as a limit.

## Partial sync

- A window is a set of scope values, not a range of a column. Dates are
  an unchanging month bucket stored on the row; rows do not move between
  buckets.
- Widening bootstraps only the new unit. Shrinking unregisters and evicts
  in one transaction; rows named by the outbox are kept until it drains.
  Evicting tells the server nothing and makes no tombstone.
- Coming back is always a fresh bootstrap.
- A query returns its rows and their coverage (complete, pending,
  missing, revoked) from one read transaction.

## What its documents say is hard

- The server cannot tell an old upsert from a meant re-creation.
- One stream: a large backlog in one unit delays all.
- The server cannot detect that it was restored from a backup; the
  operator must bump an epoch.
- The pruning horizon is held back by the slowest active client (14 days
  by default, forced at 30).

## What Mofu leaves out because of Durable Objects

- Scope resolution for each client on each pull: an actor's sockets are
  its audience.
- A partition key in every idempotency record and every log entry: the
  actor is the partition.
- A horizon tied to clients' cursors: a device behind the log takes the
  actor whole, and the actor is small.
- Realtime as a separate channel that wakes a pull: the socket is the
  line.

## Taken and not taken

- Taken: confirmation by the line and not the answer (its acknowledged
  intents are Mofu's rule 3); the base carried forward; rows and
  completeness from one read, for the client API; scenarios as the thing
  two implementations share.
- Already the same: the horizon (Mofu's log start); partitions by an
  unchanging value.
- Not taken: its own call for writing; base version 0 as the sign of a
  meant insert (Mofu's insert says what it knew: the generation it comes
  after, and how far it had seen).
- To do: set its scenario names beside Mofu's vectors. Areas Mofu's list
  may be thin in, by name only: schema changes with queued commits (28
  scenarios), eviction with a pinned outbox, a restore of the server.
