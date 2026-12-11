---
title: Device state
---

In the app's database, for each actor it syncs:

- **actor id**: the id of the actor it was last welcomed by. None at first.
- **cursor**: the version up to which it has everything. 0 at first.
- **column versions**: for each value column of each row, the version the
  actor gave with the value the device last wrote there. None for a row the
  device made and has not had answered.
- **the log**: what the app has changed and the actor has not yet answered,
  as one **operation** for each row a write of the app's changed, in the
  order the writes were made. An operation holds:
  - its **seq** ([Seq](#seq));
  - the table, the key, and whether the row was inserted, updated or
    deleted;
  - for an insert, the value of every synced column;
  - for an update, each value column it changed with the new value, and
    each counter it changed with the amount added.
- **answered through**: the number of the last batch the actor has
  answered. 0 at first. Every operation in the log has a greater seq.
- **sent through**: the seq of the last operation of the batch in flight,
  when there is one. The **batch in flight** is the operations of the log
  up to it, and its number is that seq. At most one batch is in flight per
  actor. The operations after it are **unsent**.
- **arrivals**, for each row of a paged table: the row's arrival, as the
  actor gave it. None for a row the device made and has not had answered.
  It is what says which held range a row lies in.
- **held ranges**, for each paged table: the ranges within which the device
  has every row the actor has. Once the device has caught up, the newest of
  them reaches its cursor and grows with it: that one is the **head**.

A row or a column is **waiting** while an operation in the log names it,
in flight or unsent. While a value column is waiting, the device does not
write what it receives for it ([What the device does with it](/docs/spec/receiving#what-the-device-does-with-it)),
neither the value nor the version. So the version it holds for a waiting
column is the version of the value the app's edit was made on.

An operation leaves the log when it is answered. The pages that follow
say when else: when its row is deleted by another device, and when the
device and the actor are found not to agree on what was sent
([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)). A
device may keep more with an operation than is listed here (the value
before the edit, for an app that shows it); the protocol uses none of it.

## Seq

A seq is a 64-bit integer. Each operation takes the greater of

- one more than the last seq this database gave, and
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

A batch carries one row change for each row its operations name. A row's
operations, taken in order, make its row change:

- a value column takes the value of the last operation that set it;
- the amounts added to a counter add up;
- an insert followed by updates is an insert of the row as the updates
  left it (for a counter, the inserted value plus the amounts);
- updates followed by a delete are a delete;
- an insert followed by a delete is nothing: the actor never heard of the
  row;
- an insert that follows anything else stands alone: what came before it
  for the row is dropped.

A device may combine unsent operations of a row into one in its log, by
the same rules. The one that remains takes the greatest of their seqs. An
operation in flight is never changed.
