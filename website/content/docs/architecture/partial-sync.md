---
title: Partial sync
---

By default a device holds every row of a synced table. For a table that
only grows (the lines of a chat, a feed, a log people read) the app marks
it **paged**, on the server and where it names the table on the device:

- **A device holds the newest rows, and older ones as it asks.** After time
  away it is sent the newest page and the changes to the rows it already
  holds, not everything that came meanwhile. The rest comes a page at a
  time when the app asks: before these, after these, around this row.
- **Pages are cut in the order rows reached the server.** The server
  already numbers every row by when it was made there, so the app adds no
  column. A new row is always the newest, so a page once held stays whole:
  nothing later lands inside it. The app sorts and shows the rows by any
  column it likes; only where the pages are cut is fixed.
- **The app can read where a row stands.** The number a row arrived at is
  kept on the device beside the row, and the app can read it: to say which
  of two rows came first, or to keep "read up to here" as a number that
  only grows. A row the device made has none until the server has answered.
  So the app needs no counter of its own handed out by the server, and the
  key stays one made on the device.
- **Everything else is the same**: writing, the rule for each column,
  counters, deletes. A device writes to the rows it holds.
- **Starting over is cheap.** A device that must take the sync actor again
  takes one page of a paged table.
- **Searching is the app's; bringing the rows in is Mofu's.** A device
  cannot search rows it does not hold. The app asks its own server, gets
  back keys, and hands them to Mofu, which fetches those rows (and their
  neighbours, if wanted) over its own socket. From then on they are held
  like any others: kept current, and read through the app's own library.
  Rows are not put into the device's tables from anywhere else, because
  only what comes in order on the socket is known to be no older than what
  the device has.
- **What it does not do.** Pages cannot be cut any other way than by
  arrival: not "next month's events", not "the rows that are mine". And
  Mofu runs no query on the server for the app.

**Rows chosen by a condition are not synced as such**, and that is meant. A
device that held "the rows where this is true" would need the server to
work out, for every reader, which rows came into view and which left it
with each change. Mofu's answer to "these people see these rows" is a sync
actor for them ([Access control](/docs/architecture/access)). A table that is not synced at all is simply not
named to Mofu.

## What a device holds of a table

Data is divided in four steps. The first three say where a row belongs; the
last says how much of it a device holds.

| Step | What it is |
| --- | --- |
| Sync actor | who owns the rows, who may read them, and what is kept in one order |
| Table | the app's model |
| Partition | rows that belong together for as long as they exist |
| Range | how much of a partition a device holds, in the order the rows arrived |

Below these, a row is what is synced and a column is what a conflict is
judged by ([Conflict resolution](/docs/architecture/conflicts)).

In the first version a table is one partition: the whole of it. So the two
kinds of table are two cases of one thing. A full table is one partition
held whole. A paged table is one partition held in part.

**A table divided into partitions is left for later.** The app would name a
column that is never changed (an event's calendar, a message's channel;
a column of the key is one already), and a device would hold the partitions it asks for, each whole or in pages.

- **A partition is not a condition.** The column never changes, so a row
  never passes from one partition to another, and the server has nothing
  to work out when a row changes. That is what a condition cannot promise,
  and why pages are cut by arrival and by nothing else.
- **It is not a read rule.** An identity that may connect may ask for any
  partition. What must not be seen belongs in another sync actor, as
  before.
- **Which partitions there are is the app's to say**, usually from a full
  table that lists them (the calendars, the channels).
- **Whole or in pages are two separate choices.** A range is always a range
  of one partition, so nothing new is needed to page a partition.
- **When it earns its place.** Many small divisions held by one device,
  where a sync actor for each would be a socket for each; or divisions
  that one check or one order must see together.

What is not settled is in [Open questions](/docs/project/open-questions).
