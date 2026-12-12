---
title: Sending changes
---

## push

Once caught up, with no batch in flight and at least one operation in its
log, the device sets *sent through* to the seq of its newest operation and
sends:

| Field | Meaning |
| --- | --- |
| batch | the batch's number: *sent through* |
| changes | the batch's operations as row changes, in their order ([How operations combine](/docs/spec/device-state#how-operations-combine)), each with the seq of its last operation |

Each value column of an update carries its base, as its operation holds
it. Each merging column carries a part, worked out as the message is
made ([A column that merges](/docs/spec/device-state#a-column-that-merges)).

The message is not kept. Sent again, it is made again from the batch's
operations, which do not change while in flight but for their bases
([When a batch is confirmed](#when-a-batch-is-confirmed)); it says the
same, less any operation that has left the log meanwhile. The part of a
merging column may hold more than it did, where the app has written the
column since: merged, that comes to the same as sending the two apart.

If the app changes something the batch names while it is in flight, that is
a later operation and goes out with the next batch.

No reply is sent to a push. The device learns what became of the batch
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

A row kept from the sender's identity is, for this batch, a row the actor
does not have: an *insert* of its key, an *update* and a *delete* are
*gone*. So a sender can learn that a key it may not see is taken, and
nothing more.

Below, a row **is of** a generation when the row lists it: as its own, or
as that of an insert that met it.

For an *insert*:

1. If the table or a column is not one the actor knows, the result is
   *rejected*.
2. If the row goes with a parent and the actor has no such parent of the
   generation the insert names, the result is *gone*.
3. If there is already a row with the key, two devices made the same
   row: the insert **met** it.
   - If the insert would place the row elsewhere (another value in the
     table's partition column, another parent), the result is *rejected*.
   - Otherwise the change is treated as an *update* of that row's
     columns: each value column with base 0, each counter's value as an
     amount, each merging column's document as a part. The row keeps its generation and its place, and adds the
     insert's generation to those it lists.
4. If there is no such row and the key is among the deleted keys, the
   insert must have been made knowing of the delete: it names a
   generation the deleted row listed as the one it was made *after*, or
   its *seen through* is the version of the delete or greater. Otherwise
   the result is *gone*. A key the actor has forgotten
   ([Forgetting deleted keys (tombstone expiry)](/docs/spec/actor-state#forgetting-deleted-keys-tombstone-expiry)) is not among them.
5. The app's check for the table is called with the identity and the change.
   It accepts, rejects with a reason, or accepts with some values corrected.
   A check changes only the values of columns the change carries, and
   writes nothing else. Accepting, it may also name identities the row is
   kept from. The sender's own identity is never one of them.
6. The row is inserted. Columns the change does not carry take the table's
   defaults. If the table's constraints refuse it, the result is *rejected*.
7. The actor's version goes up by one; the row and every column take it.
   The row has the generation the insert carried, and its key is no
   longer among the deleted keys. The row is kept from those the check
   named and, if it goes with a parent, from those its parent is kept
   from.

For an *update*:

1. If there is no such row, or the row is not of the generation the
   update names, the result is *gone*, whether or not the key is
   among the deleted keys. An update never makes a row.
2. Unknown table or column, a value sent for a counter, or an amount sent
   for a value column: *rejected*.
3. A column that places the row (the table's partition column, a column
   that names the row's parent) is taken out of the change if it carries
   the value the actor holds. If it carries another, the result is
   *rejected*.
4. Each value column whose version on the actor is greater than its base is
   in **conflict**: it was changed after what the device had seen. A
   column this batch has itself written is not in conflict, whatever its
   base. The column's rule decides:
   - *last*: the arriving value stands;
   - *reject*: the column is taken out of the change;
   - a function: the arriving value is replaced by what the app's function
     returns, given the value held and the value arriving.

   A value column not in conflict stands as sent. Counters and merging
   columns are never in conflict: nothing is weighed against a base.
5. If no column is left, nothing changes. The result is *rejected* if a
   rule took the columns out, and *applied* otherwise.
6. The app's check is called with the identity, the change as it now
   stands, and the row as it is now.
7. The value columns are written, the amounts are added, and each part
   is merged into the document the column holds. If the table's
   constraints refuse it, a sum does not fit a 64-bit integer, or a part
   is not one the column's format reads, the result is *rejected*.
8. The actor's version goes up by one and the written columns take it.

For a *delete*:

1. If there is no such row, or the row is not of the generation the
   delete names, nothing changes and the result is *gone*.
2. The app's check is called as for an update.
3. The row and its versions are removed, and with it every row that goes
   with it, and theirs, those kept from the sender among them. No check is
   called for those. The actor's version
   goes up by one and the key is recorded as deleted at it, with the
   generations the row listed; the keys of the rows that went with it are
   not recorded.

## A write of the app's on the server

The app's code in an actor changes a synced table through Mofu
([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
Such a write is applied as a row change of a batch is, with three
differences: there is no check; no column is in conflict, and the value
written stands (a merging column is given a part, which is merged in); an insert of a key among the deleted keys makes the row
and takes the key from among them. The actor makes the generation of a
row it inserts, and an update or a delete is of the row there is. An insert may name identities the row
is kept from, as a check may. It takes versions, is entered in the
change log and is sent to every socket like any other.

## What became of a batch

For each row change of a batch, in the order of the push, the actor
keeps:

- the seq it carried;
- **applied**, **rejected** (with a short reason) or **gone**;
- the **conflicts**: the value columns found in conflict, whatever their
  rule then did;
- for an insert that met a row, that it did.

It keeps this for the client until its next batch, and sends it with the
batch's number in every changes message that names that batch as the
client's last ([changes](/docs/spec/receiving#changes)). It carries no
values: what the actor now holds reaches the sender as it reaches every
device.

## When a batch is confirmed

A changes message that names a batch of the device's also gives the
actor's version before that batch and after it. For each update left in
the log, of a row the device holds as confirmed under the generation the
update names: where the confirmed version of a column lies after the
first and at or before the second, the batch wrote that column, and the
update's base for it is raised to that version.

Why. The operation left in the log was recorded after the batch's own,
on a row that showed the batch's value. If the actor took that value, the
later edit rests on what the actor now holds, and is not in conflict with
it. If the actor did not (the column was in conflict under *reject*, or
was written by someone else since), the column's version lies outside the
batch's, the base stays, and the next push meets the rule again.

So a device that is the only one writing gets, once confirmed, exactly
the rows its app saw.

Rejections, *gone*, conflicts and what was removed are handed to the app.
The rows are already right: an operation that did nothing has left the
log, and the app's table shows the confirmed row
([What the app sees](/docs/spec/device-state#what-the-app-sees)).
