---
title: Device state
---

In the app's database, for each actor it syncs:

- **actor id**: the id of the actor it was last welcomed by. None at first.
- **cursor**: the version up to which it has everything. None at first,
  and none again from the moment the device is told to restart until it
  has caught up: a device without a cursor has nothing to continue from.
- **seen through**: the greatest version the device has received from
  this actor, in a changes message or in an answer. It is kept through a
  restart, where the cursor is not, and given up when the actor is found
  to be another ([welcome or refuse](/docs/spec/connecting#welcome-or-refuse)).
- **generations**: for each row, its generation: the one the device made
  with the row, or the one the actor sent with it.
- **column versions**: for each value column of each row, the version the
  actor gave with the value the device last wrote there. None for a row the
  device made and has not had answered.
- **the log**: what the app has changed and the actor has not yet answered,
  as one **operation** for each row a write of the app's changed, in the
  order the writes were made. An operation holds:
  - its **seq** ([Seq](#seq));
  - the table, the key, the row's generation, and whether the row was
    inserted, updated or deleted;
  - for an insert, the value of every synced column; the generation it
    was made *after*, which is that of the last delete of the key still in
    the log, if there is one; *seen through* as it stood; and for a row
    that goes with a parent, the parent's generation;
  - for an update, each value column it changed with the new value, and
    each counter it changed with the amount added.
- **answered through**: the number of the last batch the actor has
  answered. 0 at first. Every operation in the log has a greater seq.
- **sent through**: the seq of the last operation of the batch in flight,
  when there is one. The **batch in flight** is the operations of the log
  up to it, and its number is that seq. At most one batch is in flight per
  actor. The operations after it are **unsent**.
- **last seq**: the greatest seq this database has given, for any actor.
  It is never lowered, whatever leaves the log.
- **arrivals**, for each row of a table that is paged or divided: the
  row's arrival, as the actor gave it. None for a row the device made and
  has not had answered. It is what says which held range a row lies in.
- **held ranges**, for each partition of a table that is paged or divided:
  the ranges within which the device has every row the actor has for its
  identity. A range that reaches the device's cursor and grows with it is
  the partition's **head**. A device **holds** a partition that has a
  head.
- **wanted partitions**, for each divided table: the partitions the app
  has asked the device to hold. They are kept through a restart. A wanted
  partition is held once its first page has arrived
  ([Taking up a partition](/docs/spec/receiving#taking-up-a-partition)).

A table that is neither paged nor divided has no ranges: once the device
has caught up it has every row. Nothing is kept for a row that goes with a
parent: the device holds it while it has the parent.

A row or a column is **waiting** while an operation in the log names it
under the generation the device holds for the row, in flight or unsent.
An operation for a generation the device no longer has holds nothing
back. While a value column is waiting, the device does not
write what it receives for it ([What the device does with it](/docs/spec/receiving#what-the-device-does-with-it)),
neither the value nor the version. So the version it holds for a waiting
column is the version of the value the app's edit was made on.

An operation leaves the log when it is answered. An unsent one also
leaves when its generation of the row is deleted by another device or is
found gone, and when a row it goes with is deleted, on this device or
another; one in flight stays until its answer. Any operation leaves when
the device and the actor are found not to agree on what was sent
([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)), and
when the app removes its table or its column. A batch in flight that has
lost operations, even all of them, is still in flight until it is
answered. A device may keep more with an operation than is listed here (the value
before the edit, for an app that shows it); the protocol uses none of it.

## Seq

A seq is a 64-bit integer. Each operation takes the greater of

- one more than *last seq*, and
- the device's clock, in microseconds since 1970.

So seqs rise in the order the operations were recorded, and an operation
keeps its seq for as long as it is in the log, in this database and in any
copy made of it.

The clock is there for one case. When a database is put back from a copy,
the operations recorded from then on must not take a seq the lost database
had already used, or the actor could not tell the two apart
([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)). A clock that has moved on does that
without the device knowing what the lost database did.

## How operations combine

A batch carries one row change for each generation of a row its
operations name. A generation's operations, taken in order, make its row
change:

- a value column takes the value of the last operation that set it;
- the amounts added to a counter add up;
- an insert followed by updates is an insert of the row as the updates
  left it (for a counter, the inserted value plus the amounts);
- updates followed by a delete are a delete;
- an insert followed by a delete is nothing: the actor never heard of
  that generation.

A row deleted and made again is two generations, and so two row changes:
the delete of the one, then the insert of the next, which says it was
made *after* the first.

Where a generation comes to nothing, an insert made *after* it is sent as
made after what that generation was itself made after, if anything: the
actor never heard of the one between.

A delete of a row is a delete of the rows that go with it. The device
deletes them with the row, and records no operation for them: the row's
own delete says it.

Operations are combined when a batch is made, and only then. In the log
each keeps its own seq: a copy of the database must hold the same
operations under the same seqs as the database it was made from
([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).
