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
  "steps": [{ "do": "rules", "rules": { "a": "min", "b": "last" } }, …],
  "expect": { "actor": { … }, "devices": [{ … }, { … }] }
}
```

## Where they come from

The [model](../packages/model) writes them. Each fixed test in
`packages/model/test/converge.test.ts` is a history; the world it runs in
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
- **A row** has two value columns `a` and `b`, a counter `n`, a set `s`,
  and a column that merges, `doc`, whose payload is a set of numbers and
  whose merge is their union. A row of `m` or `c` may exclude identities.
- **The actor resolves** `a` as *last* and `b` as *reject* until a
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
| `deploy`, `rollback`, `release` | the server takes another contract (`breaking` or one that only adds), goes back to the one before, and the newest build of the app becomes one for the contract the server has |
| `trim`, `forget` | the change log is trimmed, tombstones expire |
| `actorBackup`, `actorRestore` | the actor is copied, and put back as the copy |
| `deliverDownstream`, `read` | the actor delivers its entries downstream (`stored`, `lost`, or stored without the actor hearing so: `unknown`), and a reader reads one of the records waiting, in no order |

## What is expected

- **`actor`**: its version, how many entries its change log holds, and
  its rows.
- **`devices`**, in order. For each: the rows it holds as `confirmed`,
  the rows its app `sees` (the confirmed rows with the outbox on top),
  how many operations are in its `outbox`, what the app was `told` of
  each operation by its seq, and how many operations a reset handed back
  (`handedBack`). `incompatible` is there when the actor does not take
  the device's contract.
- What is relayed is not in a database, so it is expected beside the
  rows: `present` is what a device knows of the others as present (whose
  identity, which speaker, what value), and `heard` the broadcasts it
  heard, in the order heard. Each is left out when empty.
- A table with no rows is left out.

## What they are not yet

- **Not every case on the list.** These are the histories the model's
  tests already ran. The list in the protocol is longer.
- **Not messages as they go on the wire.** A step says that a message
  was read, not what its bytes were. Vectors of encoded messages come
  with the first implementation.
- **Only the end.** What holds part of the way through a history is
  asserted in the model's tests and is not in the file.
