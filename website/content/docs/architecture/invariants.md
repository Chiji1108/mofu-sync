---
title: What always holds
---

What Mofu promises, said once, apart from how it is done. A rule of the
protocol is there to keep one of these; a rule that keeps none is not
needed, and a feature is weighed by which of these it adds to or puts at
risk.

Each is checked by the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked)
where the last column says so. The others are to be, as the model grows,
or are checked by the [vectors](/docs/spec/test-vectors) of each client.

## Between a device and the server

| | What holds | In the model |
| --- | --- | --- |
| 1 | **The confirmed state is the server's.** What a device holds as confirmed is what the server held for it at the device's cursor: every row, every value, nothing else. | at every step |
| 2 | **What the app sees is the confirmed state with the device's own unconfirmed changes on top**, in the order the app made them. | by construction |
| 3 | **Once.** A batch is applied once, however often it is sent, and so is each change in it. | checked at every step; no step can send one twice, since a device never does |
| 4 | **In order.** The server applies a device's changes in the order the app made them. Every device takes the server's changes in the order the server applied them. | by construction |
| 5 | **Nothing waits for ever.** Once a device can reach the server, each of its changes is applied, rejected or found gone, and leaves the log. | at the end |
| 6 | **Devices agree.** When everything has been delivered and no log holds anything, two devices that hold the same parts of a sync actor for the same identity hold the same rows. | at the end |
| 7 | **Alone, the forecast is exact.** A device that is the only writer gets, once confirmed, exactly the rows its app saw. | at the end |
| 8 | **The cursor does not go back**, for one actor and one identity. | at every step |
| 9 | **No change is dropped unsaid.** A change that did not take effect is handed to the app with the reason: rejected by the app's check, refused by the column's rule, the row gone, or removed with a database put back from a copy. | fixed histories |

## Rows, and their lives

| | What holds | In the model |
| --- | --- | --- |
| 10 | **A delete stays.** An insert made without knowing of a delete, and younger than the period deletes are remembered for, does not bring the row back. An insert made knowing of it makes the row again. | two fixed histories |
| 11 | **An edit lands on the life it was made on.** An update or a delete made on one generation of a row never changes another, and is not refused on its own. | at every step |
| 12 | **A row's place never changes**: its partition, its arrival, whom it is kept from, the row it goes with. | one fixed history |
| 13 | **A row kept from an identity reaches none of its devices**, by any message. | at every step |
| 14 | **What a device holds of a table is whole.** Of a partition it holds and a range it holds, it has every row the server has for it. | at every step |

## On each side

| | What holds |
| --- | --- |
| 15 | **The app's tables are the app's.** Mofu adds no column to them and keeps what it needs in tables of its own. |
| 16 | **A write of the app's and its record are one.** They commit in one transaction of the device's SQLite, whichever library made the write. |
| 17 | **A batch is one transaction on the server**: the order, the app's checks, the tables, the versions and the record of the batch. |
| 18 | **The server's cost follows the rows, not the edits.** Nothing is kept for ever in proportion to the number of edits ([Cost](/docs/architecture/cost)). |

## Outside the actor

For the layers of [Downstream](/docs/architecture/downstream), which are
designed and not built. None is checked by the model yet.

| | What holds |
| --- | --- |
| 19 | **Sync rests on the actor alone.** Nothing above depends on a copy, a stream, a projection or a history having been written. |
| 20 | **The actor stays bounded**, whatever happens downstream, unless the app has named a place that must not be skipped. |
| 21 | **A projection ends as the actors are.** Once it has read everything handed on, it holds each actor's rows as the actor does, whatever was handed on twice, out of order or not at all. |
| 22 | **No gap is silent.** Entries that were not handed on are said to be missing, by the actor, without waiting for a later change. |
| 23 | **A whole history misses nothing from when it was turned on.** A history that may have gaps holds each gap on record. |
| 24 | **A copy is never newer or older than it says**, and holds no row kept from anyone. |

## What is not promised

- **How soon.** A change reaches other devices when the server and they
  are connected. There is no bound.
- **A device's clock deciding anything.** Order is the server's
  ([Conflict resolution](/docs/architecture/conflicts)).
- **A history**, by the core. Values that were written over are kept
  only as long as syncing needs them. An app that wants one adds it
  outside the actor ([History](/docs/architecture/downstream#history)).
- **A projection being of one moment.** It trails the actors, and rows
  of different actors are not of the same instant.
- **What happened before a history was turned on.**
- **A delete older than the period.** An insert that old, never sent
  until now, may make the row again.
- **A transaction of the app's arriving whole.** Each row change is
  judged alone, and one being rejected does not undo the others
  ([Open questions](/docs/spec/open)).
- **Promises between rows.** A row can arrive before the row it points
  to ([Rules for a synced table](/docs/architecture/tables)).
- **Secrecy inside a sync actor**, beyond rows kept from an identity. A
  device that may connect reads the rest ([Access](/docs/architecture/access)).
- **Anything against a server that lies**, or a device that does within
  what the app's checks allow ([What can go wrong](/docs/architecture/failure-model)).
