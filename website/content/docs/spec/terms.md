---
title: Terms
---

- **Actor**: a sync actor ([the design](/docs), [Sync actors and identities](/docs/architecture/concepts)): one stateful actor on the
  server, the tables in it and the order of the changes made to them.
- **Device**: one SQLite database of the app, on one machine. It has a
  **client id**, 16 random bytes made when Mofu's tables are first created
  and never changed.
- **Value**: what SQLite stores: null, a 64-bit integer, a 64-bit float, text
  (UTF-8) or a blob.
- **Key**: the values of a table's primary key columns, in the order the
  table declares them: one value, or several. None of them is null. A
  column of the key is never changed, as the key is not.
- **Column kind**: a synced column is a **value** column, which is set, or
  a **counter**, an integer which is added to. Device and actor agree on the
  kind of every column.
- **Row change**: a table's name, a row's key, and one of
  - **insert**, with every synced column of the row and its value. Sent by
    the actor for a paged table, it also carries the row's arrival;
  - **update**, with some of the row's columns. A value column comes with
    its value and a **base**; a counter comes with an **amount** to add;
  - **delete**.
- **Table mode**: a synced table is **full**, held whole by every device,
  or **paged**, of which a device holds the newest rows and whatever older
  ones it has asked for. Device and actor agree on the mode of every table.
- **Arrival**: the version at which the actor inserted a row. Rows of a
  table are paged in the order of their arrival, so a new row always comes
  after every row there is.
- **Partition**: a part of a table that a row belongs to for as long as it
  exists. In version 1 every table is one partition, the whole of it.
  A later version may divide a table by a column that is never changed
  ([Reserved for later](/docs/spec/reserved)).
- **Range**: the arrivals, within one partition, after one version and up
  to another, written (*after*, *through*].
- **Base**: the version of a column's value that an edit was made on: the
  version the device holds for that column when it sends ([Device state](/docs/spec/device-state)).

What a device holds of a table is said in two steps: which partitions, and
which ranges of each. A full table is one partition held whole. A paged
table is one partition held in part.

Everything a device keeps is kept per actor. A row is named by its actor, its
table and its key; logs, batches and cursors of different actors never mix.

## Other names for these

The protocol uses its own plain words. The usual names for the same things:

| Here | Elsewhere |
| --- | --- |
| the log | outbox, pending changes, change log |
| waiting | dirty, pending |
| batch in flight | in-flight or unacknowledged batch |
| deleted key | tombstone |
| change log | short log, operation log window |
| restart | snapshot, full resync |
| cursor | checkpoint, last seen version |
| catching up | initial sync, backfill |
| held range | window of a partially synced table |
