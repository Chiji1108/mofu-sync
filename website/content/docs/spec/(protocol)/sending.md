---
title: Sending changes
---

## push

Once caught up, with no in-flight batch and at least one operation in its
outbox, the device takes the seq of its newest operation as the in-flight batch's number and
sends:

| Field | Meaning |
| --- | --- |
| batch | the in-flight batch's number |
| own versions | of each batch in the device's *own versions*, the actor's version before it and after it ([When a batch is confirmed](#when-a-batch-is-confirmed)) |
| changes | the batch's operations as row changes, in their order ([How operations combine](/docs/spec/device-state#how-operations-combine)), each with the seq of its last operation |

Each value column of an update carries its base version and its edit time, as its operation holds
them, and an insert carries its edit time. They are sent whatever the column's resolution, which the device does not know. Each column of an update, of whatever representation, carries the
column generation its operation was made on, where there is one. Each merging column carries a merge payload, worked out as the message is
made ([A column that merges](/docs/spec/device-state#a-column-that-merges)).

The message is not kept. Sent again, it is made again from the batch's
operations and the own versions, neither of which changes while it is in flight; it says the
same, less any operation that has left the outbox meanwhile. The merge payload of a
merging column may hold more than it did, where the app has written the
column since: merged, that comes to the same as sending the two apart.

If the app changes something the batch names while it is in flight, that is
a later operation and goes out with the next batch.

A change made in an **atomic transaction** of the app's carries its number
([device state](/docs/spec/device-state)). The changes of one atomic transaction are sent in
one batch, one after another: where not all of them have room after what
is before them, the batch ends before the first. They are never more than a batch may hold:
the device refuses the write that would take the operations of one, as it keeps
them, over 1,000,000 bytes. And none of them carries a merge payload, whose
size is not known until the message is made: the device refuses a write of a
merging column in an atomic transaction, and an insert made in one with a
merging column that is not empty.

No reply is sent to a push. The device learns the batch result
from the changes message that carries what it did
([changes](/docs/spec/receiving#changes)).

## What the actor does with a batch

Let *n* be the last batch applied from this client.

- batch ≤ *n*: apply nothing.
- batch > *n*: apply it, as below.

Batch numbers rise; they do not follow one another without gaps. A device
that has caught up knows *n*, and sends nothing at or below it; the first
case is for a message read from a socket that should have been closed.

The batch is applied in one transaction with the app's tables, and the
app's checks run inside it. Each row change is judged on its own, in the
order sent; one being rejected does not undo the others.

The changes of one atomic transaction are the exception: they are applied
all or none. They are judged in their order, each on what those before it
made. Where one is not *applied*, whatever its result, what those before it
did is undone, with what the app's own code wrote for them, and none after it is judged. That one has its
result, and each of the others is *rejected*, which says to the app that it was
not applied because another write of its transaction was not. Where one of
them could not be read ([On the wire](/docs/spec#on-the-wire)), none is applied. The rest of the batch stands
either way. A change that is applied and changes nothing
([A batch that changes nothing](#a-batch-that-changes-nothing)) is applied.

A row that excludes the sender's identity is, for this batch, a row the actor
does not have: an *insert* of its key, an *update* and a *delete* are
*gone*. So a sender can learn that a key it may not see is taken, and
nothing more.

Below, a row **is of** a generation when the row lists it: as its own, or
as that of an insert coalesced into it.

For an *insert*:

1. If the table or a column is not one the actor knows, or a value is
   not one that may be synced (an integer outside −(2^53 − 1) to
   2^53 − 1, a float that is NaN), the result is *rejected*.
2. If the row follows a parent and the actor has no such parent of the
   generation the insert names, the result is *gone*.
3. If there is already a row with the key, two devices made the same
   row: the insert is **coalesced** into it.
   - If the insert would place the row elsewhere (another value in the
     table's partition column, another parent), the result is *rejected*.
   - The app's check is called as for an insert (step 5). If it
     rejects, or the visibility it gives is not the row's (step 7), the
     result is *rejected*: two inserts are one row only where they are
     sent to the same identities. The sender sees the row, so this tells
     it nothing it could not read.
   - Otherwise the change is treated as an *update* of that row's
     columns: each value column with base version 0 and the insert's edit time, each counter's value as an
     amount, each set's elements and each map's keys as put in, each merging column's document as a merge payload. The row keeps its generation and its placement, and adds the
     insert's generation to those it lists. That is a change even where no
     column's value changes. A column of the row that has a column
     generation is left as it is: the insert was made knowing of no row,
     so of no generation of the column.
4. If there is no such row and the key is among the tombstones, the
   insert must have been made knowing of the delete: it names a
   generation the deleted row listed as the one it was made *after*, or
   its *seen-through version* is the version of the delete or greater. Otherwise
   the result is *gone*. A key whose tombstone has expired
   ([Tombstone expiry](/docs/spec/actor-state#tombstone-expiry)) is not among them.
5. The app's check for the table is called with the identity and the change.
   It accepts, rejects with a reason, or accepts with some values corrected.
   A check changes only the values of columns the change carries, and
   writes nothing else. Accepting, it may also give the row's
   visibility: the identities it excludes, or the only identities it is
   visible to. A visibility that excludes the sender's own identity is a
   fault of the check: the result is *rejected*, the actor does not mend
   the list, and it reports the fault to the app on the server.
6. The row is inserted. Columns the change does not carry take the table's
   defaults. If the table's constraints refuse it, the row would be
   over 2 MB, or an attachment column would hold a reference the sender
   may not leave there ([A reference in a row](/docs/spec/attachments#a-reference-in-a-row)),
   the result is *rejected*.
7. The actor's version goes up by one; the row and every column take it.
   The row has the generation the insert carried. A tombstone of the key
   stays until it expires. The row's visibility is what the check
   gave, or *all*; if it follows a parent, it is visible to an identity
   only where its parent is too.

For an *update*:

1. If there is no such row, or the row is not of the generation the
   update names, the result is *gone*, whether or not the key is
   among the tombstones. An update never makes a row.
2. Unknown table or column, a value that may not be synced (as for an
   insert), or a column sent in a form that is not its
   representation's (a value for a counter, an amount for a value
   column): *rejected*.
3. A column that places the row (the table's partition column, a column
   that names the row's parent) is taken out of the change if it carries
   the value the actor holds. If it carries another, the result is
   *rejected*.
4. Each column whose column generation on the actor is not the one the
   change names for it (none, where the change names none) is taken out
   of the change: it was written before the column was restarted. This
   comes before any resolution, and is the same for every
   representation.
5. Each value column whose version on the actor is greater than its base version is
   in **conflict**: it was changed after what the device had seen. A
   column this batch has itself written is not in conflict, whatever its
   base version, nor is one whose version lies within the push's own versions: after the first
   of a pair, and at or before the second. Each value column is then **resolved**, in conflict or
   not, by the column's resolution ([Column strategies](/docs/spec/definition#column-strategies)):
   - *overwrite*: the arriving value stands;
   - *reject*: in conflict, the column is taken out of the change;
   - *latest edit*: in conflict, if the edit time held is greater than the
     arriving one, the column is taken out of the change, as refused where
     the two values differ. Otherwise the arriving value stands, and
     with it an edit time: the arriving one, or the one held if that is
     greater. An arriving edit time greater than the actor's clock is taken
     to be the actor's clock, before anything else. A value held with no
     edit time is earlier than any;
   - any other: the value is what the resolution's function returns, given the
     value held, the value arriving and whether the column is in
     conflict; or the function refuses, and the column is taken out of
     the change. *Overwrite* and *reject* are such functions too.

   A column whose value comes out as the value the actor holds is taken
   out of the change: there is nothing to write. Under *latest edit* it is
   taken out only if the edit time comes out as the one held too: the same
   value written later is a later edit, and one made between the two must
   find it in conflict. Counters, sets, maps and
   merging columns are never in conflict: nothing is weighed against a
   base version.
6. If no column is left, nothing changes. The result is *rejected* if a
   resolution refused a column; *reset* if none did and a column was
   taken out for its generation; and *applied* otherwise: **applied says
   the change was resolved, not that a value changed.**
7. The app's check is called with the identity, the change as it now
   stands, and the row as it is now.
8. The value columns are written, the amounts are added, elements and
   keys are put in and taken out, and each merge payload
   is merged into the document the column holds. If the table's
   constraints refuse it, a sum is not an integer that may be synced, the
   row would be over 2 MB, an attachment column written would hold a
   reference the sender may not leave there, or a merge payload
   is not one the column's format reads, the result is *rejected*.
9. If a column now holds another value than it did, or under *latest edit*
   another edit time, the actor's version
   goes up by one and the columns that changed take it. If none does
   (zero added, an element put in that was there, a payload that holds
   nothing new), nothing changes and the result is *applied*.

## A batch that changes nothing

A batch may be applied and change nothing: no value, no edit time the actor keeps, no generation a
row lists, no tombstone, nothing of who a row excludes or where it is
placed. Then the actor's version does not go up, no one is told of a change, and nothing is sent to any other socket. The batch is
answered all the same: its result is kept for the client, in the same
transaction, and sent down the client's line with the actor's version
as it stands ([Batch result](#batch-result)). That an actor's version
goes up and that a batch is confirmed are two things.

For a *delete*:

1. If there is no such row, or the row is not of the generation the
   delete names, nothing changes and the result is *gone*.
2. The app's check is called as for an update.
3. The row and its versions are removed, and with it every row that goes
   with it, and theirs, those that exclude the sender among them. No check is
   called for those. The actor's version
   goes up by one and the key is recorded as deleted at it, with the
   generations the row listed; the keys of the rows that followed it are
   not recorded.

## A write of the app's on the server

The app's code in an actor changes a synced table through Mofu
([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
Such a write is applied as a row change of a batch is, with three
differences: there is no check; no column is in conflict and none is
resolved, so the value written stands whatever the column's resolution, under *latest edit* with the actor's clock as its edit time (a
merging column is given a merge payload, which is merged in); an insert of a key among the tombstones makes the row,
whatever the server knew, and the tombstone stays as after a device's insert. The actor makes the generation of a
row it inserts, and an update or a delete is of the row there is. It may **restart** a column: the column holds the
value given (a set, a map or a document holds what is given and nothing
else), the column's generation is the actor's new version, and the change
is one even where the value is the one held. An insert may give the row's
visibility, as a check may, and has no writer that it must be visible to. A reference it writes
need only be to an attachment the actor has, with that size. It takes versions and is sent to every socket like any other.

## Batch result

For each row change of a batch, in the order of the push, the actor
keeps:

- the seq it carried;
- **applied**, **rejected** (with a short reason) or **gone**;
- the **conflicts**: the value columns found in conflict, whatever their
  rule then did;
- for a coalesced insert, that it was.

It keeps this for the client until its next batch, and sends it with the
batch's number in every changes message that names that batch as the
client's last ([changes](/docs/spec/receiving#changes)). It carries no
values: what the actor now holds reaches the sender as it reaches every
device.

## When a batch is confirmed

A changes message that names a batch of the device's also gives the
actor's version before that batch and after it. Where that batch was in flight, the device adds the two to its *own versions*,
with the last seq it has given. It drops those where no operation up to that seq is left in the outbox: what was recorded later was
made on the rows as they then were. So it keeps no more of them than the batches its outbox came to at one time, however long it goes on writing. Every push carries them.

Why. The operation left in the outbox was recorded after the batch's own,
on a row that showed the batch's value. If the actor took that value, the
later edit rests on what the actor now holds, and is not in conflict with
it. If the actor did not (the column was in conflict under *reject*, or
was written by someone else since), the column's version lies outside the
batch's, and the edit is in conflict.

The device looks at no row for this. It may not hold the one that was written: it never held its
partition, or has let it go, or is taking the actor whole again and has yet to be sent its page.

An *insert* that finds a row there was made knowing of none, so own versions are not looked at for it.

So a device that is the only one writing gets, once confirmed, exactly
the rows its app saw.

Rejections, *gone*, and what was removed or reset, are handed to the app, with what the operation wrote
([Kept outcomes](/docs/spec/device-state#kept-outcomes)).
The rows are already right: an operation that did nothing has left the
outbox, and the app's table shows the confirmed row
([What the app sees](/docs/spec/device-state#what-the-app-sees)).
