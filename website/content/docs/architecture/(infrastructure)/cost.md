---
title: Cost
---

Mofu is designed to be cheap to run first, and fast to sync second. The
device's own SQLite serves the person at the screen, so no one notices
whether a change reaches the server in 50 ms or in half a second. Whoever
runs the app pays for what the server writes and stores, every month,
for every user. So where the two conflict, Mofu trades sync speed
for fewer rows written, less data stored, and less time awake.

In practice:

- **Few rows written for each change.** On the server, Mofu's record of a
  row is in the row itself, packed into one column that Mofu owns
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)): a change writes the app's row
  and an index on its version. It does not write a record beside the row,
  one record per column, or a log.
- **Changes sent together.** A device has one in-flight batch at a time. What
  the app writes while that batch is unanswered goes into the next one, so many
  edits wake the sync actor once and write one record for the batch.
- **Asleep whenever nothing is sent.** Sockets hibernate, and keepalives
  are answered without waking the sync actor.
- **Nothing stored permanently that grows with edits.** The actor stores
  the latest state, plus tombstones and kept answers,
  which are dropped after a period ([Conflict resolution](/docs/architecture/conflicts)).
  What remains is one number for each device that has sent a batch.
- **Downstream costs nothing when it is left out**, and when it is used the actor writes one row for
  each delivery, not for each change ([Downstream](/docs/architecture/downstream)). What is read is each row delivered, once.
- **A reconnect reads what changed.** Catch-up finds the rows that changed
  through an index on their versions, and does not scan the tables.
- **Not everything is sent to everyone.** A paged table sends a page, not the
  table ([Partial sync](/docs/concepts/partial-sync)).

Mofu does not trade away the speed of the app's own writes on the device, or
the guarantee that every device ends in the same state.

## Measured

Measured in workerd on a laptop, with what is [built](/docs/reference/packages#built) (`pnpm measure` in `packages/durable-objects`). Rows are the rows Cloudflare
counts and bills. Times and memory are this machine's: they show how things scale, not what they are on Cloudflare.

| | Rows read | Rows written | Breakdown |
| --- | --- | --- | --- |
| A device inserts a row | 6 | 4 | the row, its key's index, the index on its version, the client's last batch |
| A device updates a column | 9 | 3 | the row, the index on its version, the client's last batch |
| A device deletes a row | 10 | 4 | the row's removal, its tombstone, the index on the tombstone's key, the client's last batch |
| The app updates 1 row | 6 | 2 | the row, the index on its version |
| The app updates 10 rows at once | 42 | 20 | the same, for each |
| The same, with an `onChange` | | +0 | besides what `onChange` itself writes |
| The same, where `onChange` throws | | +2 | the event log entry, and the app's own write that was undone |
| A device connects, having missed nothing | 3 | 0 | |
| It missed 10 rows out of 10,000 | 12 | 0 | |
| A new device receives 10,000 rows | 10,004 | 0 | |
| The app inserts a row of a paged table | 5 | 4 | the row, its key's index, the index on its version, the index that pages are read by |
| A device asks for a page of 50, out of 5,001 rows | 52 | 0 | the same for the newest page and for older ones |
| A row is overwritten before a device that is being sent parts has been sent it | | +2 | the row as it was, and its removal later ([with several devices](/docs/project/catch-up-compared#as-built-with-several-devices)) |

These figures are for an actor with one synced table, except the two about pages. Each additional table adds two to four rows read to a push, an
update or a connection: the actor looks at the end of that table's index on versions.

Mofu's record in a row is 22 bytes when the row was only inserted, and 42 when one column has been written since, in addition to two versions.

**Sending a lot at once**, with a device that keeps writing the whole time. The rows are 200 bytes each.

| | In one turn: memory, longest wait of the writer | In parts: memory, longest wait |
| --- | --- | --- |
| 50,000 rows (14 MB) to 1 device | +56 MB, 126 ms | +43 MB, 13 ms |
| 200,000 rows (59 MB) to 1 device | +134 MB, 450 ms | +64 MB, 32 ms |
| 50,000 rows to 5 devices at once | +133 MB, 442 ms | +67 MB, 51 ms |
| 200,000 rows to a device that reads nothing | +139 MB, 318 ms | +19 MB, 8 ms |
| 50,000 rows to 5 that read nothing | +159 MB, 92 ms | +34 MB, 14 ms |

Memory is for the whole process, above what it used when idle (39 MB), and includes what the collector had not yet freed. Sent in one turn, memory grows with the total size. Sent in parts, it
does not, and the 59 MB took 0.8 seconds instead of 0.5. With nothing being sent, the writer waited 3 ms.

A transaction is never split, whatever its size: when the app wrote 50,000 rows in one transaction, everyone waited 1.1 seconds. An app that can write in
smaller transactions should.

**On Cloudflare itself**, once in December 2026, each figure from one run and timed from the laptop that made the request:

| Rows of 200 bytes, in one transaction | The transaction | Another request to the same actor waited |
| --- | --- | --- |
| 5,000 | 0.5 s | 0.3 s |
| 20,000 | 1.1 s | 0.9 s |
| 100,000 | 4.7 s | 4.5 s |
| 200,000 | 12.8 s | 12.7 s |

Everyone waits for as long as the transaction takes. When rows are also derived during the write (`@mofu-sync/derived`, a
workspace with seven rules), 100,000 rows in one transaction took 9 seconds and 200,000 took 19; 300,000 exceeded the 30 seconds
of processor time an actor has for one request, and the actor was reset. Whether any of it was stored was not checked.

`rebuild` and `check` for that workspace, with the rows in one table that has no index for its rule:

| Rows | `check` | `rebuild` | Rows read by each |
| --- | --- | --- | --- |
| 50,000 | 0.4 s | 0.4 s | 0.8 million |
| 100,000 | 0.6 s | 1.0 s | 1.6 million |
| 200,000 | 1.1 s | 1.0 s | 3.2 million |

So at these sizes a rebuild is far from the 30 seconds, and is billed as sixteen rows read for each row it has. Nothing larger was tried,
and no other shape of rule.

## To be measured

The numbers Mofu will publish, and the
ones used to judge a change to Mofu:

| Measure | What is counted |
| --- | --- |
| rows written per change | the server's rows written for one change by the app, for one batch, and for one connection |
| rows read per reconnect | what the server reads to catch a device up, by how much changed and by the size of the tables |
| storage per row | Mofu's bytes stored for each of the app's rows, on the server and on the device |
| bytes per change | what crosses the wire for one changed value |
| cost of a million changes | at Cloudflare's prices, with a breakdown |
| cost of a write on the device | the app's write with Mofu's triggers compared to without |
| time to converge | from one device's write to another device holding it |
