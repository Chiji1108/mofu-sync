---
title: What always holds
---

This page lists what Mofu guarantees, independent of how it is implemented.
Every rule of the protocol exists to preserve one of these invariants. A rule
that preserves none is unnecessary, and a feature is evaluated by which
invariants it adds to or puts at risk.

The last column says where the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked)
checks an invariant. The others will be checked as the model grows, or are
checked by each client's [test vectors](/docs/spec/test-vectors).

## Between a device and the server

| | Invariant | In the model |
| --- | --- | --- |
| 1 | **The confirmed state is the server's.** A device's confirmed state is exactly what the server held for that device at the device's cursor: every row, every value, nothing else. | at every step |
| 2 | **The app sees the confirmed state with the device's own unconfirmed changes applied on top**, in the order the app made them. | by construction |
| 3 | **Once.** The server applies a batch once, however many times it is sent, and applies each change in it once. | at every step; the steps include reading a push twice |
| 4 | **In order.** The server applies a device's changes in the order the app made them. Every device applies the server's changes in the order the server applied them. | by construction |
| 5 | **No change waits forever.** Every change a device makes is applied, rejected or found gone, and leaves the outbox, under the conditions in [Liveness conditions](#liveness-conditions). | at the end |
| 6 | **Devices converge.** Once everything has been delivered and every outbox is empty, two devices that hold the same parts of a sync actor for the same identity hold the same rows. | at the end |
| 7 | **A sole writer's local view is exact.** A device that is the only writer ends up, once confirmed, with exactly the rows its app saw, as long as the server only stores what it is sent ([When the local view is exact](#when-the-local-view-is-exact)). | at the end |
| 8 | **The cursor never moves backward** for a given actor and identity. An actor's version never moves backward either: anything that sets the actor back must give it a new id, and version 1 has nothing that sets an actor back ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)). | at every step |
| 9 | **No change is dropped silently.** A change that did not take effect is handed to the app with the reason: the app's check rejected it, the column's resolution refused it, the row is gone, or it was removed from the outbox because the actor is no longer the same actor or the app's contract changed. | fixed histories |

## Rows and their lives

| | Invariant | In the model |
| --- | --- | --- |
| 10 | **A delete holds.** An insert made without knowledge of a delete, and more recent than the period for which deletes are remembered, does not bring the row back. An insert made with knowledge of the delete creates the row again. | two fixed histories |
| 11 | **An edit applies to the life it was made on.** An update or a delete made on one generation of a row never changes another generation, and is not refused on its own. | at every step |
| 12 | **A row's placement never changes**: its partition, its arrival version, the identities it excludes, and the row it follows. | one fixed history |
| 13 | **A row never reaches a device of an identity it is not visible to**, in any message, whether the row names the identities it excludes or the only identities it is for. The row's writer is never one of the excluded. | at every step |
| 14 | **A device's part of a table is complete.** For a partition and a range that a device holds, it has every row the server has for them. | at every step |

### Liveness conditions

"Once a device can reach the server" means all of the following. Invariants
5 and 6 are guaranteed under these conditions:

- the device stays connected long enough to say hello, catch up and push,
  and does so again each time it is disconnected;
- every message sent on a socket that stays open is delivered;
- the app stops writing, on the device and on the server, long enough for
  the outbox to empty. Only one batch is in flight at a time, so a device
  that never stops writing always has something unsent;
- neither the actor nor the device's database is set back again and again
  without end.

The model ends in exactly this state: every device is connected, every
message is delivered, and each device pushes until its outbox is empty.

### When the local view is exact

A device computes what the app sees without the server
([What the app sees](/docs/spec/device-state#what-the-app-sees)). For a
sole writer, that is exactly what the server will hold, unless the server
does more than store what it is sent:

- the app's check corrects a value or refuses the change;
- a value column resolves to something other than the value sent (it
  rejects on a conflict, keeps the greater value, or runs a function);
- a constraint on the server's table refuses a row that the device's table
  allowed;
- a column the device did not send takes a default on the server that
  differs from the device's default.

In each case the app sees its own value until the confirmed row arrives,
and then the server's. `mofu check` compares the columns of the two tables, their types, whether each may be null, and
the key ([How agreement is known](/docs/architecture/definition#how-agreement-is-known)). It does not compare defaults
or other constraints, so the last two are the app's to avoid.

## On each side

| | Invariant |
| --- | --- |
| 15 | **The app's tables on a device belong to the app.** A synced table has one column, declared by the app, for the sync actor a row belongs to. Mofu adds no column of its own and keeps what it needs in its own tables. On the server, Mofu keeps its own columns on each synced table. They are never sent to a device, and no contract names them. |
| 16 | **An app write and its record are atomic.** They commit in one transaction of the device's SQLite, whichever library made the write. |
| 17 | **A batch is one transaction on the server**: the order, the app's checks, the tables, the versions and the record of the batch. |
| 18 | **Server cost scales with rows, not edits.** Nothing that grows with the number of edits is kept forever ([Cost](/docs/architecture/cost)). What is kept forever is listed under [What stays](#what-stays). |

### What stays

In addition to the app's rows and Mofu's record of each:

| Item | Grows with | Bound |
| --- | --- | --- |
| A client's last batch number | databases that have ever pushed | never dropped; a few bytes each. The batch result is dropped after the period |
| A tombstone | deletes within the period for which deletes are remembered, counting each life of a key separately | dropped after that period |
| The generations a row lists | inserts coalesced into the row | 8 bytes each; a row created once on one device lists one |
| The event log, where there is one | changes made while `onChange` throws | empty once `onChange` has been told of all of them |
| What is kept for downstream | nothing | a few numbers per actor, however long the stream is unreachable |
| A column that merges ([Columns that merge](/docs/architecture/conflicts#columns-that-merge)) | the edits made to that document, where the format keeps a trace of them | the format's own bound, which the app chose. A row's maximum size on the server caps it |
| A device's outbox | writes made while it cannot reach the server | none on the device: it is the user's own disk, and the changes are theirs |

An app with very many databases that each push once and never return (a
new client id for each install) grows the first item without bound.
Whether a client that has not been seen for a long time may be dropped, at
the cost of applying a batch twice if it returns, is an
[open question](/docs/project/open-questions).

## Outside the actor

These invariants cover [downstream](/docs/architecture/downstream). The model checks 21 to 23 at the end, with
records lost, repeated, late and out of order, and a projection that is
asked to refill at any moment.

| | Invariant |
| --- | --- |
| 19 | **Sync does not wait for downstream**, and works the same without it. Nothing above depends on a stream or a projection. It all rests on the actor alone. |
| 20 | **The actor stays bounded**, whatever happens downstream. Only an `onChange` that keeps throwing makes it grow. |
| 21 | **A projection converges to the actors.** Once writes stop and every delivered record has been read, it holds the rows each actor holds, even if records were delivered twice, late or out of order. |
| 22 | **A refill terminates, and ends in the right state**, from any state of the projection and whatever is written in the meantime. |
| 23 | **Nothing deleted comes back** in a projection, however late a record of it arrives, within the time the stream keeps records. |

## What Mofu does not guarantee

- **Latency.** A change reaches other devices when they and the server are
  connected. There is no bound.
- **The order in which people made their edits.** The server sets the
  order, and no device's clock decides anything, except between two
  conflicting edits to a column that asks for it
  ([The edit made last](/docs/architecture/conflicts#the-edit-made-last)).
  There, the order is as accurate as the clocks.
- **Anything about relayed messages**: whether a presence or a broadcast
  arrives, in what order, or how soon
  ([Presence and broadcast](/docs/concepts/presence-and-broadcast)).
  Only a row must not be lost.
- **A history**, in the core. Overwritten values are kept only as long as
  sync needs them. An app that wants a history adds one with
  [`onChange`](/docs/architecture/server#when-changed-is-called).
- **A projection that reflects one moment.** It trails the actors, and
  rows from different actors are not from the same instant.
- **A delete older than the period.** An insert that old, never sent until
  now, may create the row again.
- **An app transaction arriving whole, unless the app asks for it.** Each row change is judged alone,
  and rejecting one does not undo the others. Only the writes an app makes in `atomic()`, to one sync actor,
  are applied all or none ([Writes applied all or none](/docs/reference/client#writes-applied-all-or-none)).
- **Guarantees across rows.** A row can arrive before the row it points to
  ([Rules for synced tables](/docs/concepts/synced-tables#rules-for-synced-tables)).
- **Secrecy inside a sync actor**, beyond rows that exclude an identity. A
  device that may connect reads everything else ([Access control](/docs/concepts/access-control)).
- **Anything against a server that lies**, or against a device that lies
  within what the app's checks allow ([What can go wrong](/docs/architecture/failure-model)).
