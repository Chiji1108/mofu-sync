---
title: Terms
---

The words this specification uses, grouped by what they are about. Each is
written in lower case in a sentence, and is the name of a type or a field
where an SDK has one.

This page is where a name is decided. The specification, the design, the
course, the figures and every SDK use the names as they are written here;
a language spells one in its own way (`full_resync` on the wire,
`fullResync` in TypeScript) and means the same thing.

## Actors and identity

- **Sync actor**, or **actor**: one stateful actor on the server, the
  tables in it and the order of the changes made to them
  ([Sync actors](/docs/concepts/sync-actors)).
- **Actor id**: a text made at random that names an actor's database (a UUID, in the host that is built), made when
  its tables are first created. An actor whose database was set back in time is
  another actor, and must have another id.
- **Device**: one SQLite database of the app, on one machine.
- **Client id**: a text made at random that names a device (a UUID, in the client that is built), made when Mofu's
  tables are first created in it, and made anew only where the app has the
  device go on as a new client
  ([A database set back](/docs/spec/connecting#a-database-set-back)).
- **Identity**: who a socket speaks for, as the app told the actor when the
  socket was opened ([Connecting](/docs/spec/connecting)). Several devices
  may have one identity.

## Data model

- **Value**: what SQLite stores: null, an integer, a 64-bit float, text
  (UTF-8) or a blob. A synced integer is from −(2^53 − 1) to 2^53 − 1,
  and a synced float is finite: neither NaN nor an infinity.
- **Row size**: the bytes of the values of a row's synced columns together: a text as its UTF-8, a blob as itself, an integer or a float
  as 8, a null as nothing. A synced row is 2 MB at most (2,000,000 bytes). A device and an actor count it alike, each of the row it holds; a device counts it in SQL, in a
  database whose encoding is UTF-8, as `length(cast(value as blob))` for a text or a blob, so that a device in any language counts it alike.
- **What follows a row**: the rows that have it as their parent, and those that have them. Together they are 2 MB at most (2,000,000 bytes), each counted as its insert written as JSON, though a socket carries it as fewer bytes, and the row itself not counted. Only the actor counts it, and rejects the operation that would pass it.
  `vectors/sizes/row.json` has cases.
- **Attachment**: bytes kept in object storage, outside every row: one
  upload, which never changes. Its **attachment id** is 16 random bytes
  its device made. An actor has an attachment as **granted** (a device
  may send its bytes) or **stored** (they are there); a row may
  reference it as either. The actor
  **releases** it when no row has referenced it for a while: the actor
  no longer has the id, and the bytes are deleted later
  ([Attachments](/docs/spec/attachments)).
- **Reference**: the value of an **attachment column**: an attachment's
  id and size, with its media type, a name, and a part that is the
  app's.
- **Primary key**, or **key**: the values of a table's primary key columns,
  in the order the table declares them: one value, or several (a
  **composite primary key**). None of them is null. A column of the key is
  never changed, as the key is not.
- **Row generation**, or **generation**: 8 random bytes that name one life
  of a row, from its insert to its delete. Whoever makes the row makes it:
  the device, in the write that inserts the row, or the actor for a write
  of the app's on the server. A row deleted and made again under its key
  is another generation. Generations are Mofu's to keep: no column the app declares
  holds one.
- **Column generation**: the version at which an actor last **restarted**
  a column of a row. A column never restarted has none. An actor sends a
  row's column generations with the row, a device keeps them with its
  confirmed rows, and each column of an update a device sends names the
  one it was made on.
- **Update** and **column restart**: an update changes a column within
  its generation, and is resolved by the column's strategy. Restarting a
  column puts a value in it and begins a new generation of it, whatever
  its strategy. Only the app's code on the server restarts a column.

A change is of three generations, one inside the next: the actor's, which
its actor id names; the row's; and the column's. It is applied only where
all three are the ones it was made on. What ends each is different (an
actor restored, a row deleted, a column restarted) and so is what the app
is told, but the rule is one: **what was made on one generation does not
reach another** ([Lifecycles](/docs/architecture/lifecycles)).
- **Coalesced insert**: an insert of a key that the actor already had a
  row for, where the rules let the two be one row
  ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
  The row then lists both generations, and a change that names either is
  a change to that row. Nothing is thrown away as a duplicate, and no
  document is merged: that is a merging column's word.
- **Column strategy**, or **strategy**: how one column is synced
  ([Column strategies](/docs/spec/definition#column-strategies)). Its
  parts:
  - **Representation**: what a device records of a write and sends. A
    synced column is a **value** column, which is set; a **counter**, an
    integer which is added to; a **set** or a **map**, whose elements or
    keys are put in and taken out; or a **merging** column, a blob that
    holds a document, into which a merge payload is merged (its
    representation is *payload*). Device and actor agree on the
    representation of every column.
  - **Compaction**: how a device joins operations on one column before
    it sends them. It follows from the representation, and loses
    nothing: a value column's writes are not joined.
  - **Resolution**: what the actor makes of a write to a value column:
    *overwrite*, *reject*, *latest edit*, *first*, *max*, *min*, *any*, *all*, or *server*, a function
    of the app's. The actor's alone.
- **Sync definition**: what the app writes: the synced tables, and a
  strategy for each column. **Sync contract**: the part of it a device
  and an actor agree on. It includes schema-declared resolutions and constraints and excludes Worker functions. It is written as a manifest. **Contract digest**, or **digest**: a fingerprint of
  the contract ([Definition](/docs/spec/definition)).
- **Merge format**, or **format**: what device and actor share for a
  merging column, from a library the app chose. It gives two things. To
  **merge** a merge payload into a document: merging payloads in any order,
  and merging one more than once, give the same document. And the **merge
  payload**: what one document holds that another does not. A whole
  document is a merge payload, and
  an empty column is a document that holds nothing. Mofu reads no document
  itself.

## Partial synchronization

- **Partition**: the rows of a table that hold one value in the table's
  **partition column**, a column that is never changed. A table that has
  such a column is **partitioned**, and a device holds the partitions it
  has asked for. A table that has none is one partition, which every
  device holds.
- **Table mode**: a synced table is **full**, of which a device holds
  every row of a partition it holds, or **paged**, of which it holds the
  newest rows of the partition and whatever older ones it has asked for.
- **Parent**: a table may say that each of its rows **follows** one row
  of another table, its parent, named by columns that hold the parent's
  key and are never changed. Such a table has no mode and no partition
  column of its own. A parent may itself follow a parent. A row that
  follows a parent is synced where its parent is, excluded from whom its
  parent is, and deleted when its parent is: more than a foreign key that
  cascades.
- **Arrival version**: the version at which the actor inserted a row. Rows
  of a partition are paged in the order of their arrival versions, so a
  new row always comes after every row there is.
- **Visibility**: which identities an actor sends a row to. It is one of
  three: *all*; *exclude*, every identity but those listed; *include*,
  those listed and no other. It is fixed when the row is inserted
  ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
  and is usually *all*. A row is **visible to** the identities it is sent
  to, and **excludes** every other, whichever of the three says so. A row
  is always visible to the identity that wrote it.
- **Row placement**: a row's partition, its arrival version and its
  visibility. A row that follows a parent has its parent's placement, and
  is visible to an identity only where both the parent and what its own
  insert said are. A row's placement never changes.
- **Range**: the arrival versions, within one partition, after one version
  and up to another, written (*after*, *through*].
- **Held range**: a range within which a device has every row the actor
  has for its identity. The one that reaches the device's cursor and grows
  with it is the partition's **head**, and a device **holds** a partition
  that has a head.

What a device holds of a table is said in two steps: which partitions, and
which ranges of each. Of a row that follows a parent it is said in one:
the device holds it if it has the parent.

Device and actor agree, for every table, on its mode, its partition column
and the parent its rows follow ([The sync definition](/docs/spec/definition)).

## Local state

What a device keeps, for each actor it syncs
([Device state](/docs/spec/device-state)).

- **Confirmed state**: what the actor has sent the device, as against what
  the app has changed since. A **confirmed row** is one row of it. It is
  not a before-image: what arrives from the actor keeps it up to date.
- **Write**: a change the app makes to its own database, through its own
  ORM. Mofu has no API for it.
- **Operation**: what a write did to one row, as the device recorded it:
  an insert, an update or a delete, with what is needed to send it.
- **Outbox**: the operations the actor has not yet confirmed, in the order
  the writes were made. What the app reads is the confirmed state with the
  outbox applied on top.
- **Sequence number**, or **seq**: the number of an operation. A database
  never gives one twice, whatever leaves the outbox
  ([Seq](/docs/spec/device-state#seq)).
- **Base version**: the version of a column's value that an update was
  made on: the version the device held for that column, in the row the
  app saw, when the operation was recorded.
- **Own versions**: the versions a device's earlier batches took, of those
  confirmed while operations waited behind them.
- **Cursor**: the version up to which the device has everything it holds.
  A device with no cursor has nothing to continue from.
- **Seen-through version**: the greatest version the device has received
  from an actor.
- **Account**: the identity a device's database belongs to. It has one for good.
- **Synced identity**: the identity, and the membership, the device took its rows under, as
  welcome named it. A device says it in hello, and an actor that welcomes
  it under another resyncs it in full.

A cursor and a seen-through version are not the same thing. The cursor is
given up when a resync begins and set again when it ends; the seen-through
version is kept
through it, and says what an insert recorded meanwhile knew of.

## Synchronization protocol

- **Row change**: a table's name, a row's key, the generation it is about,
  and one of
  - **insert**, with every synced column of the row and its value. Sent by
    a device, it also says what the device knew of the key: the generation
    it was made **after**, if the device had deleted one, and the version
    the device had seen through (its seen-through version); and for a row that follows a parent,
    the parent's generation. Sent by the actor, it also carries the row's arrival version;
  - **update**, with some of the row's columns. Sent by a device, a value
    column comes with its value and a base version, a counter with an
    **amount** to add, and a merging column with a merge payload. Sent by the
    actor, a value column comes with its value and its version, a counter
    with its value, a merging column with the document the actor holds,
    and an update made of a coalesced insert with that insert's generation.
    Sent by a device, each column also names the column generation it was
    made on, where the device holds one. Sent by the actor, a column that
    was restarted comes with its new generation and with what it now
    holds whole, a merging column's document included;
  - **delete**.

  An update and a delete touch the row that lists the generation they
  name, and no other. An operation is what a device keeps; a row change is
  what is sent.
- **Batch**: the row changes of one push, applied by the actor in one
  transaction. Its number is the sequence number of its last operation.
- **In-flight batch**: the batch a device has sent and has not been told
  of. There is at most one for each actor
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).
- **Catch-up**: what an actor sends a device that connects, up to the
  actor's version at that moment: what the rows have come to since the
  device's cursor, or a full resync.
- **Full resync**, or **resync**: catch-up in which the actor sends its
  state whole, as inserts, and the device writes it over its confirmed
  state. It is a procedure, not a snapshot: the outbox is kept and sent
  after it.
- **Refused**: told that it may not connect, and why: nobody is signed in,
  the identity may not, or the actor is no more. The device stops, keeps
  everything, and connects again only where the app has it
  ([Access](/docs/spec/access#refused)).
- **Recheck**: the app says that an identity's access has changed, and the
  actor asks again about each of its sockets
  ([When the app is asked](/docs/spec/access#when-the-app-is-asked)).
- **Membership**: which time an identity was let in, where the app names it.
  Let in anew, a person is to a device as another
  ([Membership](/docs/spec/access#membership)).

## Conflicts and outcomes

- **Conflict**: an update of a value column whose base version is not the
  version the actor holds for it, where that version is none of the device's own. Under *reject* the write is refused;
  under *latest edit* the edit times say which of the two stands; a
  *server* function is told of it.
- **Edit time**: when a value was written, by the clock of the device that
  wrote it. It is sent with every value, and looked at only in conflict,
  and only under *latest edit*.
- **Change result**, or **result**: what an actor did with one row change
  of a batch.
  - **applied**: the actor resolved the change. It says nothing of
    whether a value changed: the lesser of two under *max* is applied,
    and changes nothing.
  - **rejected**, with a short reason: a resolution or a check of the app's
    refused it.
  - **gone**: the row, or the generation the change names, is not there
    for this sender. A row the sender is excluded from answers the same
    way, so that nothing is learned of it.
  - **reset**: every column of the change was made on a column generation
    the actor has since ended. Nothing was wrong with the write, and
    writing it again is the app's to decide.
- **Batch result**: the change results of a batch's row changes, which the actor keeps for the client until its next
  batch.
- **Operation outcome**: what an app is told of an operation that has left
  the outbox: a change result, or
  - **removed**: no result will come. The operation may have been
    applied. It happens once the actor has dropped what it kept, and at a
    reset, of what was in flight.
  - **reset**, where it is not a change result: the operation was taken
    out of the outbox at a reset without ever being sent. Either way it
    was made on something that has since begun again.
- **Reset**: a device empties its outbox for one actor and hands its
  operations to the app, because they can no longer be sent to it: the
  actor is another than before, or the app's contract changed what they mean
  ([Reset](/docs/spec/connecting#reset)). A full resync follows. A full
  resync alone keeps the outbox; a reset does not.
- **Incompatible**: an actor's answer to a hello whose contract it does
  not take. The device keeps its outbox, sends nothing and tries again
  ([Contracts that differ](/docs/spec/connecting#contracts-that-differ)).

A change result is the actor's, and there are four. An outcome is what reaches
the app, and there are five. *Removed* and *reset* are not failures, so the outcomes
other than *applied* have no one word: this specification names them.

## Storage and recovery

What an actor keeps besides the app's rows
([Actor state](/docs/spec/actor-state)).

- **Version**: a counter in an actor. Every row change the actor applies
  takes the next number.
- **Tombstone**: what an actor keeps of one life of a row that was deleted: its table, key,
  generations, arrival version and visibility, and the version of the delete.
- **Tombstone expiry**: an actor drops a tombstone after a period its host
  sets (`tombstoneRetention`; `@mofu-sync/durable-objects` fixes it at 90 days), counted from when the row was deleted, by
  the actor's clock; or never. After the same period it may drop a batch
  result, which is when an operation can be told *removed*.
- **Expired through**: the greatest version of a tombstone that has expired. A device whose cursor is before it
  takes the actor whole.
- **Event log**: every change in full, in order, kept in the actor where the app's `changed` failed, until it has been told.
  No part of sync.
- **Released object**: the bytes of an attachment an actor has released,
  or of an upload given up, by their name in storage, until they are
  deleted.
- **Set back**: a database is as it was at an earlier time. Of an actor, version 1 has no way to do it
  ([An actor set back](/docs/spec/actor-state#an-actor-set-back)). Of a device, Mofu takes for granted that it does
  not happen, and stops where it finds that it did.

An outbox and an event log are not the same thing. The outbox is a
device's, and holds what is not yet confirmed. The event log is an
actor's, and holds what is.

Everything a device keeps is kept per actor. A row is named by its actor, its
table and its key; outboxes, batches and cursors of different actors never
mix.

## Near names

Words used elsewhere for something close, and how what is meant here
differs.

| Here | Elsewhere | The difference |
| --- | --- | --- |
| outbox | pending changes, mutation queue | It holds operations on rows, as recorded from the app's own writes. There is no mutation the app names. |
| confirmed row | base row, before-image, server snapshot | It is not fixed at the first write: what arrives keeps changing it. |
| batch result | acknowledgement | It says the result of each row change, not only that the batch arrived. |
| tombstone | tombstone | The same. |
| row generation | incarnation, row epoch | The same as an incarnation. |
| event log | operation log, write-ahead log, changefeed | Nothing is worked out from it: devices catch up from the rows. It is a transactional outbox, empty once all are told. |
| full resync | snapshot, initial sync | A procedure. A device's first catch-up is one; so is one after the actor's tombstones have expired. |
| catch-up | initial sync, backfill | It also covers what a device missed while it was away. |
| cursor | checkpoint, last seen version | Not the last version seen: that is the seen-through version. |
| held range | window, subscription | Of a paged table, by arrival version. |
| parent | foreign key that cascades | It also decides where the row is synced and whom it is excluded from. |
| blob | blob, attachment, file | A value in a row, inside SQLite. Bytes kept outside it are an attachment, and the row holds a reference to them. |
| visibility | per-row access control, an allow or a deny list | Fixed at insert, and never changed. It decides who is sent a row, not who may do what: that is the app's check and the sync actor. |
