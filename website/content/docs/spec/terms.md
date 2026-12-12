---
title: Terms
---

- **Actor**: a sync actor ([the design](/docs), [Sync actors and identities](/docs/architecture/concepts)): one stateful actor on the
  server, the tables in it and the order of the changes made to them.
- **Device**: one SQLite database of the app, on one machine. It has a
  **client id**, 16 random bytes made when Mofu's tables are first created
  and never changed.
- **Identity**: who a socket speaks for, as the app told the actor when the
  socket was opened ([Connecting](/docs/spec/connecting)). Several devices
  may have one identity.
- **Value**: what SQLite stores: null, a 64-bit integer, a 64-bit float, text
  (UTF-8) or a blob.
- **Key**: the values of a table's primary key columns, in the order the
  table declares them: one value, or several. None of them is null. A
  column of the key is never changed, as the key is not.
- **Generation**: 8 random bytes that name one life of a row, from its
  insert to its delete. Whoever makes the row makes it: the device, in the
  write that inserts the row, or the actor for a write of the app's on
  the server. A row deleted and made again under its key is another
  generation. A row also lists the generations of inserts that **met**
  it: two devices that made the same row each named it their own way, and
  a change that names any of them is a change to that row. Generations
  are kept in Mofu's own tables, not in the app's.
- **Column kind**: a synced column is a **value** column, which is set; a
  **counter**, an integer which is added to; or a **merging** column, a
  blob that holds a document, which is merged into. Device and actor
  agree on the kind of every column.
- **Format**: what device and actor share for a merging column, from a
  library the app chose. It gives two things. To **merge** a part into a
  document: merging parts in any order, and merging one more than once,
  give the same document. And the **part** of one document that another
  does not hold. A whole document is a part, and an empty column is a
  document that holds nothing. Mofu reads no document itself.
- **Row change**: a table's name, a row's key, the generation it is about,
  and one of
  - **insert**, with every synced column of the row and its value. Sent by
    a device, it also says what the device knew of the key
    ([Device state](/docs/spec/device-state)): the generation it was made
    **after**, if the device had deleted one, and the version the device
    had **seen through**; and for a row that goes with a parent, the
    parent's generation. Sent by the actor for a table that is paged or
    divided, it also carries the row's arrival;
  - **update**, with some of the row's columns. Sent by a device, a value
    column comes with its value and a **base**, a counter with an
    **amount** to add, and a merging column with a part. Sent by the
    actor, a value column comes with its value and its version, a counter
    with its value, a merging column with the part the actor merged in,
    and an update made of an insert that met the row with that insert's
    generation;
  - **delete**.

  An update and a delete touch the row that lists the generation they
  name, and no other.
- **Partition**: the rows of a table that hold one value in the table's
  **partition column**, a column that is never changed. A table that
  has such a column is **divided**, and a device holds the partitions it
  has asked for. A table that has none is one partition, which every
  device holds.
- **Table mode**: a synced table is **full**, of which a device holds
  every row of a partition it holds, or **paged**, of which it holds the
  newest rows of the partition and whatever older ones it has asked for.
- **Parent**: a table may say that each of its rows **goes with** one row
  of another table, its parent, named by columns that hold the parent's
  key and are never changed. Such a table has no mode and no partition
  column of its own. A parent may itself go with a parent.
- **Arrival**: the version at which the actor inserted a row. Rows of a
  partition are paged in the order of their arrival, so a new row always
  comes after every row there is.
- **Kept from**: the identities an actor never sends a row to. They are
  fixed when the row is inserted ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
  Usually there are none.
- **Place**: a row's partition, its arrival and whom it is kept from. A row
  that goes with a parent has its parent's place, and is kept besides from
  whomever its own insert added. A row's place never changes.
- **Range**: the arrivals, within one partition, after one version and up
  to another, written (*after*, *through*].
- **Base**: the version of a column's value that an edit was made on: the
  version the device held for that column, in the row the app saw, when
  the edit was recorded ([Device state](/docs/spec/device-state)).
- **Confirmed**: what the actor has sent a device, as against what the
  app has changed since.

What a device holds of a table is said in two steps: which partitions, and
which ranges of each. Of a row that goes with a parent it is said in one:
the device holds it if it has the parent.

Device and actor agree, for every table, on its mode, its partition column
and the parent its rows go with.

Everything a device keeps is kept per actor. A row is named by its actor, its
table and its key; logs, batches and cursors of different actors never mix.

## Other names for these

The protocol uses its own plain words. The usual names for the same things:

| Here | Elsewhere |
| --- | --- |
| the log | outbox, pending changes, change log |
| confirmed row | base row, before-image, server snapshot |
| what became of a batch | acknowledgement, mutation result |
| batch in flight | in-flight or unacknowledged batch |
| deleted key | tombstone |
| generation | incarnation, row epoch |
| change log | short log, operation log window |
| restart | snapshot, full resync |
| cursor | checkpoint, last seen version |
| catching up | initial sync, backfill |
| held range | window of a partially synced table |
| goes with, parent | child row, a foreign key that cascades |
| kept from | per-row visibility, an exclusion list |
