# Vectors

The cases every implementation of the protocol is tested against, in a form
any language can read. What they must cover is listed in
[the protocol](../website/content/docs/spec/(compatibility)/test-vectors.md).

Each file is one history: steps taken in order, and what the sync actor
and every device hold when they are done.

```json
{
  "name": "under min, the lower value stands whichever arrives last",
  "devices": 2,
  "steps": [{ "do": "rules", "rules": { "a": "min", "b": "overwrite" } }, …],
  "expect": { "actor": { … }, "devices": [{ … }, { … }] }
}
```

## Where they come from

The [model](../packages/model) writes them. Each fixed test in
`packages/model/test/converge.test.ts` is a history (the ones in
[`attachments/`](#attachments) are from `attachments.test.ts`); the world it runs in
records every step, and the state it ends in is the vector's `expect`.

```sh
cd packages/model
pnpm vectors   # write them
pnpm test      # fails where a file is not what the model makes
```

A file is never edited by hand. The test also gives each vector's steps
to a new world and checks that it ends the same, so the steps alone are
the history.

## The world

A vector is in the model's terms, which are small on purpose.

- **Devices** are numbered from 0. The first two are one identity's (1),
  the rest another's (2).
- **Three tables.** `t` is held whole. `m` is partitioned and paged, two
  rows to a page. `c` follows a row of `m` (`parent`).
- **A row** has two value columns `a` and `b`, of which only `b` may be null, a counter `n`, a set `s`,
  and a column that merges, `doc`, whose payload is a set of numbers and
  whose merge is their union. A row of `m` or `c` may exclude identities.
- **The actor resolves** `a` as *overwrite* and `b` as *reject* until a
  `rules` step says otherwise.

## Steps

What a device's app does:

| Step | What happens |
| --- | --- |
| `insert`, `set`, `add`, `elements`, `merge`, `delete` | a write through the app's database on device `d`. `bad` marks one the app's check on the server will refuse |
| `want`, `unwant`, `letGo`, `older`, `fetch` | a partition of `m` wanted or not, all of it but its newest page let go of, its next older page asked for, one row asked for |
| `identity` | someone else signs in on the device |
| `update` | the app starts again as the newest build |
| `present`, `shout` | a presence said, a broadcast sent |

What carries messages. Nothing moves unless a step moves it, so a vector
fixes the order in which messages arrive:

| Step | What happens |
| --- | --- |
| `connect`, `disconnect` | device `d`'s socket opens (and it says hello), or closes with what was on its way lost |
| `push` | device `d` sends its outbox, if it may |
| `actorReads` | the actor reads the next message from device `d` |
| `deviceReads` | device `d` reads the next message from the actor |
| `replay` | the actor is given device `d`'s last push a second time |
| `reopen` | device `d` loses its connection and connects again, while the actor still has the socket and what was sent on it |
| `actorReadsEarlier` | the actor reads the next message from the oldest such socket of device `d`, or with none left finds it closed |

What the server and its operator do:

| Step | What happens |
| --- | --- |
| `serverInsert`, `serverSet`, `serverAdd`, `serverMerge`, `serverRestart`, `serverDelete`, `serverShout` | a write of the app's own on the server (`serverRestart` restarts a column), and a broadcast from it |
| `rules` | the server is deployed with other resolutions |
| `pass`, `clock` | so much `time` passes; device `d`'s clock is set `ahead` of the server's, or behind it |
| `deploy`, `rollback`, `release` | the server takes another contract (`breaking` or one that only adds), goes back to the one before, and the newest build of the app becomes one for the contract the server has |
| `trim`, `forget` | the change log is trimmed, tombstones expire |
| `actorBackup`, `actorRestore` | the actor is copied, and put back as the copy: it raises its epoch, goes back and starts |
| `raiseEpoch` | the first part of a restore alone: the actor raises its epoch and goes on. An `actorRestore` that follows finishes it, and does not raise the epoch again unless the actor started in between |
| `actorStarts` | the actor stops and starts, and reads its epoch; its sockets stay open, unless it finds that it is another |
| `deviceBackup`, `deviceRestore`, `startAsNewClient` | device `d`'s database is copied, and put back as the copy with the app started again; the app goes on as a new client, where the device found that it was set back |
| `deliverDownstream`, `read` | the actor delivers its entries downstream (`stored`, `lost`, or stored without the actor hearing so: `unknown`), and a reader reads one of the records waiting, in no order |

## What is expected

- **`actor`**: its version, how many entries its change log holds, and
  its rows.
- **`devices`**, in order. For each: the rows it holds as `confirmed`,
  the rows its app `sees` (the confirmed rows with the outbox on top),
  how many operations are in its `outbox`, what the app was `told` of
  each operation by its seq, and how many operations a reset handed back
  (`handedBack`). `incompatible` is there when the actor does not take
  the device's contract, and `unconfirmed` when the device found that its
  database was set back.
- What is relayed is not in a database, so it is expected beside the
  rows: `present` is what a device knows of the others as present (whose
  identity, which speaker, what value), and `heard` the broadcasts it
  heard, in the order heard. Each is left out when empty.
- A table with no rows is left out.

What the actor sent is not in a vector, only what everyone held at the end.
So a name that ends "the device is sent nothing of it" is checked by the
model's own tests; an implementation that sends more, and ends the same,
passes the vector and not the specification.

## Attachments

The vectors in `attachments/` are of a smaller model, of attachments
alone ([the rules](../website/content/docs/spec/(protocol)/attachments.md)).
Their world and their steps are their own:

- **Devices** are 0, 1 and 2, each an identity of its own, and all are
  connected at the start.
- **Attachments** are numbered. Each has two parts, and a size here is a
  number of parts. Part `p` (from 0) of attachment `n` holds the number
  `100 * (p + 1) + n`, unless the step gives its `content`.
- **Uploads** are named `n0`, `n1` and so on, in the order the actor began
  them. An implementation makes its names at random, so compare by order.
  An object has the name of its upload.
- **Time** is a number that only `pass` moves. The actor can be restored
  over 5, and an attachment no row references is kept for 1. What is due
  is done once *more* than that has passed, and only at an `alarm`.

| Step | What happens |
| --- | --- |
| `ask` | a device sends `attach`. `size` is there where it says another than the file's |
| `send` | a device sends a part to the upload it was last told, and the server asks the actor about it. Let in, the part is on its way to storage |
| `put` | a part on its way reaches storage |
| `report` | storage's answer to a part reaches the device, or is `lost` |
| `complete` | a device gives the marks it has: all of them, or with `early` the ones so far. With `stops`, the actor stops once storage has completed the upload, and answers nothing |
| `end` | storage ends the upload the attachment has |
| `write`, `delete` | a row is written that references the attachment, for its writer and those in `visibleTo`, or is deleted |
| `read` | a device asks for the bytes. With `slow`, the answer is made now and is on its way |
| `answer` | an answer on its way reaches the device |
| `connect`, `disconnect` | a device's socket opens or closes. A restore closes them all |
| `pass`, `alarm` | time goes by; the actor does what is due |
| `land` | a delete the actor asked of storage arrives, or is `lost` |
| `restore` | the actor is as it was `back` steps before |

`which` picks one of those on their way, from 0, the oldest first.

What is expected at the end: the **`actor`**'s attachments, rows and
released objects (`since` when), the objects and the open uploads in
**`storage`**, and what each device is **`waiting`** for. And what was
**`said`** to a device along the way, by the step it was said at, counted
from 0: an upload's name, `stored` or `taken` for `ask`; `applied` or
`rejected` for `write`; the status of an HTTP request; and `stored` when
the actor says so on the socket. Within one step the order is of no
meaning between the socket and HTTP.

## What they are not yet

- **Not every case on the list.** These are the histories the model's
  tests already ran. The list in the protocol is longer.
- **Not messages as they go on the wire.** A step says that a message
  was read, not what its bytes were. Vectors of encoded messages come
  with the first implementation.
- **Only the end**, but for what is said of attachments. What else holds
  part of the way through a history is asserted in the model's tests and
  is not in the file.
