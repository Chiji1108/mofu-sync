---
title: Cost
---

Mofu is built to be cheap to run before it is built to be fast to sync. The
person at the screen is served by the device's own SQLite, so whether a
change reaches the server in 50 ms or in half a second is not felt. What the
server writes and keeps is paid for by whoever runs the app, every month,
for every user. So where the two pull apart, Mofu gives up speed of sync
for fewer rows written, less kept, and less time awake.

What that decides:

- **Few rows written for each change.** On the server Mofu's record of a
  row is in the row, packed into one column of Mofu's
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)): a change writes the app's row
  and an index on its version, not a record beside the row, not one
  per column, and no log.
- **Changes sent together.** A device gathers what the app wrote over a
  short moment into one batch, so many edits wake the sync actor once and
  write one record of the batch.
- **Asleep whenever nothing is said.** Sockets hibernate, and keepalives
  are answered without waking the sync actor.
- **Nothing kept for good that grows with edits.** The latest state, and
  tombstones and kept answers,
  which are dropped after a period ([Conflict resolution](/docs/architecture/conflicts)).
  What stays is one number for each device that has sent a batch.
- **What is downstream costs nothing where it is left out**, and where it is there the actor writes one row for
  each telling, not for each change ([Downstream](/docs/architecture/downstream)). What is read is each row told, once.
- **A reconnect reads what changed.** Catch-up finds the rows that changed
  by an index on their versions, and does not search the tables.
- **Not everything sent to everyone.** A paged table sends a page, not the
  table ([Partial sync](/docs/architecture/partial-sync)).

What is not given up: the speed of the app's own writes on the device, and
that every device ends in the same state.

## Measured

In workerd on a laptop, with what is [built](/docs/reference/packages#built) (`pnpm measure` in `packages/durable-objects`). Rows are those Cloudflare
counts and bills. Times and memory are this machine's, and say how things grow, not what they are on Cloudflare.

| | Rows read | Rows written | Of which |
| --- | --- | --- | --- |
| A device inserts a row | 6 | 4 | the row, its key's index, the index on its version, the client's last batch |
| A device updates a column | 9 | 3 | the row, the index on its version, the client's last batch |
| A device deletes a row | 10 | 4 | the row taken out, its tombstone, the index on the tombstone's key, the client's last batch |
| The app updates 1 row | 6 | 2 | the row, the index on its version |
| The app updates 10 rows at once | 42 | 20 | the same, for each |
| The same, with an `onChange` | | +0 | beside what `onChange` itself writes |
| The same, where `onChange` throws | | +2 | the event log's entry, and the app's own write that was undone |
| A device connects that missed nothing | 3 | 0 | |
| It missed 10 rows of 10,000 | 12 | 0 | |
| A new device takes 10,000 rows | 10,004 | 0 | |
| The app inserts a row of a paged table | 5 | 4 | the row, its key's index, the index on its version, the index pages are read by |
| A device asks for a page of 50, of 5,001 rows | 52 | 0 | the same for the newest and for those before them |
| A row is written over that a device being sent parts has yet to be sent | | +2 | the row as it was, and its removal later ([with several devices](/docs/project/catch-up-compared#as-built-with-several-devices)) |

These are of an actor with one synced table, but for the two on pages. Each further table adds two to four rows read to a push, an
update or a connection: the end of its index on versions is looked at.

Mofu's record in a row is 22 bytes where the row was only inserted and 42 where one column was written since, beside two versions.

**Sending much at once**, with a device that writes all the while. The rows are 200 bytes each.

| | In one turn: memory, longest wait of the writer | In parts: memory, longest wait |
| --- | --- | --- |
| 50,000 rows (14 MB) to 1 device | +56 MB, 126 ms | +43 MB, 13 ms |
| 200,000 rows (59 MB) to 1 device | +134 MB, 450 ms | +64 MB, 32 ms |
| 50,000 rows to 5 devices at once | +133 MB, 442 ms | +67 MB, 51 ms |
| 200,000 rows to a device that reads nothing | +139 MB, 318 ms | +19 MB, 8 ms |
| 50,000 rows to 5 that read nothing | +159 MB, 92 ms | +34 MB, 14 ms |

The memory is the whole process's, above what it took idle (39 MB), with what the collector had not yet freed. Sent in one turn it grows with all there is. In parts it
does not, and the 59 MB took 0.8 seconds in place of 0.5. Without anything being sent, the writer waited 3 ms.

A transaction is not cut, whatever its size: the app writing 50,000 rows in one held everyone up for 1.1 seconds. An app that can write in
smaller ones should.

**On Cloudflare itself**, once in December 2026, each figure from one run and timed from the laptop that asked:

| Rows of 200 bytes, in one transaction | The transaction | Another request to the same actor waited |
| --- | --- | --- |
| 5,000 | 0.5 s | 0.3 s |
| 20,000 | 1.1 s | 0.9 s |
| 100,000 | 4.7 s | 4.5 s |
| 200,000 | 12.8 s | 12.7 s |

Everyone waits for as long as the transaction takes. Where rows are also worked out as it writes (`@mofu-sync/derived`, a
workspace with seven rules), 100,000 rows in one transaction took 9 seconds and 200,000 took 19; 300,000 went over the 30 seconds
of processor time an actor has for one request, and the actor was reset. Whether anything of it was kept was not looked at.

`rebuild` and `check` of that workspace, with the rows in one table that has no index for its rule:

| Rows | `check` | `rebuild` | Rows read by each |
| --- | --- | --- | --- |
| 50,000 | 0.4 s | 0.4 s | 0.8 million |
| 100,000 | 0.6 s | 1.0 s | 1.6 million |
| 200,000 | 1.1 s | 1.0 s | 3.2 million |

So a rebuild is far from the 30 seconds at these sizes, and is billed as sixteen rows read for each row it has. Nothing larger was tried,
and no other shape of rule.

## To be measured

The numbers Mofu will publish, and the
ones a change to Mofu is judged by:

| Measure | What is counted |
| --- | --- |
| rows written per change | the server's rows written for one change of the app's, for one batch, and for one connection |
| rows read per reconnect | what the server reads to catch a device up, by how much changed and by the size of the tables |
| room per row | Mofu's bytes kept for each row of the app's, on the server and on the device |
| bytes per change | what crosses the wire for one changed value |
| cost of a million changes | at Cloudflare's prices, with what makes it up |
| cost of a write on the device | the app's write with Mofu's triggers against without |
| time to agree | from one device's write to another device holding it |
