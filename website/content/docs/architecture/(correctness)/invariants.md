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
| 3 | **Once.** A batch is applied once, however often it is sent, and so is each change in it. | at every step; a push is read twice among the steps |
| 4 | **In order.** The server applies a device's changes in the order the app made them. Every device takes the server's changes in the order the server applied them. | by construction |
| 5 | **Nothing waits for ever.** Each change of a device is applied, rejected or found gone, and leaves the outbox, given what is said under [When it ends](#when-it-ends). | at the end |
| 6 | **Devices agree.** When everything has been delivered and no outbox holds anything, two devices that hold the same parts of a sync actor for the same identity hold the same rows. | at the end |
| 7 | **Alone, the forecast is exact.** A device that is the only writer gets, once confirmed, exactly the rows its app saw, where the server only takes what it is sent ([When the forecast is exact](#when-the-forecast-is-exact)). | at the end |
| 8 | **The cursor does not go back**, for one actor and one identity. An actor restored is another actor, and under one epoch an actor's version does not go back either ([The epoch](/docs/architecture/control-plane#the-epoch)). | at every step |
| 9 | **No change is dropped unsaid.** A change that did not take effect is handed to the app with the reason: rejected by the app's check, refused by the column's resolution, the row gone, or taken out of the outbox when the actor was restored or the app's contract changed. | fixed histories |

## Rows, and their lives

| | What holds | In the model |
| --- | --- | --- |
| 10 | **A delete stays.** An insert made without knowing of a delete, and younger than the period deletes are remembered for, does not bring the row back. An insert made knowing of it makes the row again. | two fixed histories |
| 11 | **An edit lands on the life it was made on.** An update or a delete made on one generation of a row never changes another, and is not refused on its own. | at every step |
| 12 | **A row's placement never changes**: its partition, its arrival version, whom it excludes, the row it follows. | one fixed history |
| 13 | **A row reaches no device of an identity it is not visible to**, by any message, whether it names those it excludes or the only ones it is for. Its writer is never one of them. | at every step |
| 14 | **What a device holds of a table is whole.** Of a partition it holds and a range it holds, it has every row the server has for it. | at every step |

### When it ends

"Once a device can reach the server" means all of these, and 5 and 6 are
promised under them:

- the device stays connected for long enough to say hello, catch up and
  push, and does so again whenever it is cut off;
- every message sent on a socket that stays open is delivered;
- the app stops writing, on the device and on the server, for long enough
  for the outbox to empty: one batch is in flight at a time, so a device that
  never stops writing always has something unsent;
- the actor is not restored, and the device's database is
  not, again and again without end.

The model's end is this: every device is connected, every message is
delivered, and each pushes until its outbox is empty.

### When the forecast is exact

A device works out what the app sees without the server
([What the app sees](/docs/spec/device-state#what-the-app-sees)). Alone,
that is exactly what the server will hold, unless the server does more
than take what it is sent:

- the app's check corrects a value, or refuses the change;
- a value column is resolved to something other than the value sent
  (it rejects on a conflict, it keeps the greater, a function);
- a constraint of the server's table refuses a row the device's allowed;
- a column the device did not send takes a default on the server that
  differs from the device's.

In each the app sees its own value until the confirmed row arrives, and
then the server's. The check of [Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check)
is there so that the last two do not happen by accident.

## On each side

| | What holds |
| --- | --- |
| 15 | **The app's tables on a device are the app's.** Mofu adds no column to them, asks for no change to them, and keeps what it needs in tables of its own. On the server Mofu keeps three columns of its own on each synced table, which no device is sent and no contract names. |
| 16 | **A write of the app's and its record are one.** They commit in one transaction of the device's SQLite, whichever library made the write. |
| 17 | **A batch is one transaction on the server**: the order, the app's checks, the tables, the versions and the record of the batch. |
| 18 | **The server's cost follows the rows, not the edits.** Nothing is kept for ever in proportion to the number of edits ([Cost](/docs/architecture/cost)). What is kept for ever is listed under [What stays](#what-stays). |

### What stays

Besides the app's rows and Mofu's record of each:

| What | Grows with | Bound |
| --- | --- | --- |
| A client's last batch number | databases that have ever pushed | never dropped; a few bytes each. The batch result is dropped after the period |
| A tombstone | deletes, each life of a key for itself, within the period deletes are remembered for | dropped after it; kept for good only where the app says never to forget |
| The generations a row lists | inserts coalesced into the row | 8 bytes for each; a row made once on one device lists one |
| The event log, where there is one | changes while `changed` throws, or while a destination cannot be reached | empty once all are told; a destination may say how long an entry waits |
| A column that merges ([Columns that merge](/docs/architecture/conflicts#columns-that-merge)) | the edits made to that document, where the format keeps a trace of them | the format's own; the app chose it. A row's largest size on the server bounds it |
| A device's outbox | writes made while it cannot reach the server | none on the device: it is the person's own disk, and the changes are theirs |

An app with very many databases that push once and never return (a new
client id for each install) grows the first without end. Whether a
client long unseen may be dropped, at the price of applying a batch twice
should it return, is an [open question](/docs/project/open-questions).

## Outside the actor

For the layers of [Downstream](/docs/architecture/downstream), which are
designed and not built. 21 and 22 are checked by the model at the end:
one reader, records lost, repeated and out of order, an actor restored
from a copy.

| | What holds |
| --- | --- |
| 19 | **Sync does not wait for what is downstream.** Nothing above depends on a copy, a stream, a projection or a history having been written. It rests on the actor and [the control plane](/docs/architecture/control-plane). |
| 20 | **The actor stays bounded**, whatever happens downstream, unless the app has named a destination for which no entry is dropped, or its `changed` keeps throwing. |
| 21 | **A projection ends as the actors are.** Once it has read everything delivered downstream, it holds each actor's rows as the actor does, whatever was delivered downstream twice, out of order or not at all. |
| 22 | **No gap is silent.** Entries that were not delivered downstream are said to be missing, by the actor, without waiting for a later change. |
| 23 | **A whole history misses nothing from when it was turned on.** A history that may have gaps holds each gap on record. |
| 24 | **A copy is never newer or older than it says**, and holds no row that excludes anyone. |

## What is not promised

- **How soon.** A change reaches other devices when the server and they
  are connected. There is no bound.
- **The order in which people made their edits.** Order is the server's, and
  no device's clock decides anything, but between two edits in conflict of a
  column that asks for it
  ([The edit made last](/docs/architecture/conflicts#the-edit-made-last)).
  There it is as right as the clocks are.
- **Anything of what is relayed**: that a presence or a broadcast
  arrives, in what order, or how soon
  ([Presence and broadcast](/docs/architecture/presence-and-broadcast)). What must not
  be lost is a row.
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
- **Secrecy inside a sync actor**, beyond rows that exclude an identity. A
  device that may connect reads the rest ([Access](/docs/architecture/access)).
- **Anything against a server that lies**, or a device that does within
  what the app's checks allow ([What can go wrong](/docs/architecture/failure-model)).
