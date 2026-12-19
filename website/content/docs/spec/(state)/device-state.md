---
title: Device state
---

A device keeps two things apart: what the actor has confirmed, and what
the app has changed since. What the app reads is the first with the second
applied on top ([What the app sees](#what-the-app-sees)).

A database is of one **account**: the identity it was first opened for,
kept in it beside the client id. Opened for another, the device stops
before it reads or tells anything. So what one person wrote is not sent,
nor shown, as another's. A database nobody is signed in for is the app's
alone: rows written before it was opened with an account are of no actor
until the app gives them to one.

In the app's database, for each actor it syncs:

- **actor id**: the id of the actor it was last welcomed by. None at first.
- **cursor**: the version up to which it has everything it holds. None at
  first, and none again from the moment the device is told to resync
  until it has caught up: a device without a cursor has nothing to
  continue from.
- **synced identity**: the identity the device took its rows under, as welcome
  named it ([welcome, incompatible or refused](/docs/spec/connecting#welcome-incompatible-or-refused)).
  Set when a full resync is caught up.
- **seen-through version**: the greatest version the device has received from
  this actor. It is kept through a full resync, where the cursor is not, and
  given up when the actor is found to be another.
- **manifest**: the manifest the device last caught up under
  ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)).
- **confirmed rows**: every row the device holds, as the actor last sent
  it. With each row Mofu keeps, in its own tables:
  - its generation, and the generations of inserts coalesced into it;
  - for each value column, the version the actor gave with its value;
  - its arrival version.

  A row the outbox does not name is in the app's table as the actor sent it,
  and nothing more is kept. For a row the outbox names, the app's table
  holds what the app sees, and Mofu keeps the confirmed row beside it:
  the row as it was before the app's first unanswered write (taken by the
  trigger in that write's transaction), brought up to date by what
  arrives. Where the app made the row, what is kept is that the actor has
  sent none. A row that followed one the app deleted is kept beside too, though the outbox
  names only the row that was deleted: where the actor refuses the delete, all of them are seen again.
- **the outbox**: what the app has changed and the actor has not yet
  confirmed, as one **operation** for each row a write of the app's
  changed, in the order the writes were made. An operation holds:
  - its **seq** ([Seq](#seq));
  - where the app made it in an **atomic transaction**, a number that the
    operations of that transaction have and no other has: the seq of the
    first of them. An atomic transaction is one transaction of the app's
    on this database, opened for one sync actor: its operations for that
    actor are applied by it all or none
    ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
    A write in it to another actor's rows is refused, and so is a write
    of a merging column, which is said by whatever operation waits for
    that document and not by one of the transaction's own;
  - the table, the key, the row's generation, and whether the row was
    inserted, updated or deleted;
  - for an insert, the value of every synced column that is not a
    merging column; the generation it
    was made *after*, which is that of the last delete of the key still in
    the outbox, if there is one; *seen-through version* as it stood; for a row
    that follows a parent, the parent's generation; and its edit time;
  - for an update, each value column it changed with the new value and
    its **base version**, the version the device held for that column in the row
    the app saw, and its edit time; each counter it changed with the amount added; and each
    merging column it changed, with nothing more
    ([A column that merges](#a-column-that-merges)).

  An **edit time** is when the write was made, by the device's clock.

  An update changed a column where the column holds another value after it
  than before. A column written with the value it held is not among the
  operation's, and an update that changes no synced column is no
  operation. (A library may write a whole row for one column.)

  A delete of a row that others follow is one operation. Those that followed it leave the app's
  tables in the same transaction, and nothing is recorded of them. A row cannot be
  inserted whose parent is not in the app's table.
- **in-flight batch**: the operations of the outbox up to one seq, from
  the moment they are sent until a message from the actor says they were
  applied. That seq is the batch's **number**. At most one batch is in
  flight per actor.
- **own versions**: of each batch confirmed while operations waited behind it, the actor's version before it and after
  it, and *last seq* as it was confirmed. What waits of the operations up to that seq was made knowing of what the batch wrote. Dropped when
  none of those is left, and at a reset
  ([When a batch is confirmed](/docs/spec/sending#when-a-batch-is-confirmed)).
- **last batch**: the number of the last batch sent to this actor. It is
  written in the transaction that makes the batch, before it is sent, and is
  kept through a reset. Where the device begins to sync an actor it is *last seq*:
  an actor the device synced before may have had batches up to that
  ([A database set back](/docs/spec/connecting#a-database-set-back)).
- **outcomes**: of each operation that has left the outbox and was not applied, until the app
  has dealt with it ([Kept outcomes](#kept-outcomes)).
- **last seq**: the greatest seq this database has given, for any actor.
  It is never lowered, whatever leaves the outbox.
- **held ranges**, for each partition of a table that is paged or partitioned:
  the ranges within which the device has every row the actor has for its
  identity. A range that reaches the device's cursor and grows with it is
  the partition's **head**. A device **holds** a partition that has a
  head.
- **wanted partitions**, for each table that is paged or partitioned: the
  partitions the device is to hold, each with when the app last had a use for it. They are kept through
  a full resync. One the app has had no use for during a time is let go of, where the app allows it: only
  while the device has caught up and the outbox holds nothing for the actor ([Letting go](/docs/spec/receiving#letting-go)).
  A wanted partition is held once its first page has
  arrived ([Taking up a partition](/docs/spec/receiving#taking-up-a-partition)). A table that is not partitioned is one partition.
- **wanted rows**: of a wanted partition, the places the app asked to read on from, each an arrival version and which way; and the keys of rows the app has asked for and that have not come
  ([What is asked for](/docs/spec/receiving#what-is-asked-for)).

A table that is neither paged nor partitioned has no ranges: once the device
has caught up it has every row. Nothing is kept for a row that follows a
parent: the device holds it while it has the parent.

An operation leaves the outbox when a message from the actor says its batch,
or a later one, was applied ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)),
at a reset ([Reset](/docs/spec/connecting#reset)),
and when the app removes its table or its column. Nothing else removes
one: not a delete that arrives, not a range let go. An operation needs no
row on the device to be sent.

## What the app sees

The rows of the app's tables are the confirmed rows with the outbox applied
on top: each operation in order, by the rule the actor applies a row
change by ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
So on the device as on the actor:

- an insert that finds the row there is an update of it;
- an update or a delete of a generation the row does not list does
  nothing;
- an insert of a row that follows a parent the device does not have, or
  has under another generation, does nothing;
- a delete takes the rows that follow the row;
- a counter is the confirmed value with the outbox's amounts added; a
  set or a map is the confirmed one with the outbox's elements or keys
  put in and taken out.

The device applies what it can know. It does not run the app's check, and
it does not know how the actor resolves a value column: it takes each
operation's value as written. It knows
nothing of tombstones or of rows that exclude it. Where the actor then
decides otherwise, the confirmed row says so when it arrives.

The app can also read a row's arrival version. It is the confirmed row's, where the row the app sees is of a
generation the confirmed row lists, and there is none otherwise: for a row
the app made that is not confirmed, and for one the app deleted and made again.
It changes in the transaction that changes what the app sees: a trigger takes it
away when the app deletes the row, and it returns with the row if the
delete is refused.

It can read too whether a row is **pending**: whether the outbox holds an
operation on its key. And it can read which actors have an operation in the
outbox, on a row the app still has or not.

It can wait for the operations it has made so far: until none for that actor, up to the *last seq* as
it stood when the app asked, is in the outbox.

Whenever a confirmed row changes or an operation leaves the outbox, the
device works out again the rows the outbox names, and writes them with its
triggers told to record nothing. Columns of the app's table that are not
synced are left as they are.

A write of the app's that would make a synced row larger than a row may be ([Row size](/docs/spec/terms#data-model)) is
refused as it is made, and nothing of it is recorded: the actor would reject it. The rows the device writes itself are not
counted. A row within the limit here may still be over it at the actor, where another column holds more.

## A column that merges

The app writes a whole document to a merging column, as it writes any
value. A trigger cannot say what one document holds that another does
not, so the operation records only that the column was written. While such an
operation of the same row generation and the same column generation is in the outbox and in no batch, another write of the column adds none: the
one that waits says it already. The row generation is the first the row lists.

- **What the app sees.** For a merging column that an operation in the
  outbox names, the app's table holds the app's own document. When the rows
  are worked out again, the column is written as the confirmed document
  with the app's own merged into it. A column no operation names is
  written as confirmed. So a merge payload that arrives is under the app's
  unanswered writes at once, and takes nothing from them. What was merged in so
  is of the app's own document from then on, for the app writes the whole of it: where two devices
  made a row of one key, and the confirmed one is deleted while the app's waits, what the app was shown of its document is sent within the app's. A
  device that was away when that row came and went was not shown it, and sends its own alone. An operation that was sent
  carried what the document held then; the app sees all the same what was merged in since, and its next write sends it.
- **What is sent.** When a push is made, a merging column an update names
  carries the part of the app's document that the confirmed document
  does not hold, and an insert carries the app's document. A format that
  cannot say such a merge payload sends the whole document, which merges to the
  same.
- **What was refused.** An operation that did nothing leaves the outbox, and
  the column is then written as confirmed, unless a later operation still
  names it. One document cannot be told apart into what each write
  added: where a later write of the same column waits, the next push
  carries what the refused one carried, with it.

A device that does not have the format leaves the column out of its
table. It neither writes the column nor keeps it.

## Kept outcomes

An operation leaves the outbox when it is answered, or at a reset. Where it was not applied, the device writes its
outcome in the same transaction. So at every moment an operation is in the outbox, or was applied, or has its outcome kept.

An outcome holds the operation's seq, its actor, table and key, whether it inserted, updated or deleted, what it wrote (every
value of an insert; each value and amount of an update), and the outcome itself, for *rejected* with the reason the actor gave.

The device tells the app the outcomes in the order of their seqs, and removes each once the app says that it has dealt with it.
An app closed before that is told again. It is told at least once, and by the seq it can tell a second telling.

They are no longer the actor's: they stay when the device lets go of it, and through every reset.

## Seq

A seq is a 64-bit integer: one more than *last seq*. So seqs rise in the
order the operations were recorded, and none is given twice.

That holds for a database that only moves forward. A database set back
to an earlier state, or copied and opened in two places, gives seqs it
has given before, and the actor cannot tell the operations apart. The
device finds most such cases at the welcome, and stops
([A database set back](/docs/spec/connecting#a-database-set-back)).

## How operations combine

A batch says what its operations say, in their order. What the actor does
with a batch is defined one operation at a time.

A device may join operations of one generation of one row where the
result is the same whatever the actor makes of them, and only there.
Writes to a column made on different column generations are never
joined: one of them may be answered *reset* and the other not.

- a value column set more than once is **not** joined: each write is
  sent, in order, with its own base version and edit time. What the actor makes of two
  writes is its resolution's to say, and a device does not know it: the
  greater of 70 and 30 is not the last of them;
- the amounts added to a counter add up;
- of a set or a map, the last write of each element or key stands;
- writes of a merging column are one merge payload;
- an insert followed by updates is an insert of the row as the updates
  left it (for a counter, the inserted value plus the amounts), but for
  its value columns: an update of a value column stays an update after
  the insert, for the same reason. Where the insert is coalesced into
  a row another device made, its values are resolved too;
- updates followed by a delete are a delete.

An insert followed by a delete is not joined into nothing. If the insert
meets a row another device made, the delete is of that row.

A row deleted and made again is two generations: the delete of the one,
then the insert of the next, which says it was made *after* the first.

A delete of a row is a delete of the rows that follow it. The device
deletes them with the row, and records no operation for them: the row's
own delete says it.

Operations are joined when a batch is made, and only then. In the outbox
each keeps its own seq: a copy of the database must hold the same
operations under the same seqs as the database it was made from
([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).

## Attachments

Beside the database a device keeps a store of bytes by attachment id,
and in the database what it needs to finish sending the attachments it
made ([What the device does](/docs/spec/attachments#what-the-device-does)).
A reference in a row is a value, and is kept as any value is: in the
confirmed row, and in an operation.
