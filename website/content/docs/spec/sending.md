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
| changes | the row changes the batch's operations combine into ([How operations combine](/docs/spec/device-state#how-operations-combine)), in the order the app first touched the rows |

Each value column of an update carries its base, taken from the column
versions (0 where there is none).

The message is not kept. Sent again, it is made again from the batch's
operations: an operation in flight is never changed, and neither is the
version of a waiting column. It says the same, less any operation that
has left the log meanwhile.

If the app changes something the batch names while it is in flight, that is
a later operation and goes out with the next batch.

## What the actor does with a batch

Let *n* be the last batch applied from this client.

- batch = *n*: send the kept answer again; apply nothing.
- batch > *n*: apply it, as below.
- batch < *n*: the device is out of step. Close the socket.

Batch numbers rise; they do not follow one another without gaps.

The batch is applied in one transaction with the app's tables, and the
app's checks run inside it. Each row change is judged on its own; one being
rejected does not undo the others.

A row kept from the sender's identity is, for this batch, a row the actor
does not have: an *insert* of its key and an *update* are answered *gone*,
and a *delete* changes nothing.

For an *insert*:

1. If there is already a row with the key, two devices made the same
   row: the insert **met** it. The change is treated as an *update* of
   that row's columns: each value column with base 0, each counter's
   value as an amount. The row keeps its generation and its place. For
   the rest of the batch, the generation the insert carried stands for
   the row's own.
2. If there is no such row and the key is among the deleted keys, the
   insert must have been made knowing of the delete: it names the deleted
   generation as the one it was made *after*, or its *seen through* is
   the version of the delete or greater. Otherwise the result is *gone*.
   A deleted key recorded under another generation of the parent than the
   insert names does not count: that row went with a parent that is gone.
   A key the actor has forgotten ([Forgetting deleted keys (tombstone expiry)](/docs/spec/actor-state#forgetting-deleted-keys-tombstone-expiry)) is not among them.
3. If the table or a column is not one the actor knows, the result is
   *rejected*.
4. If the row goes with a parent and the actor has no such parent of the
   generation the insert names, the result is *gone*.
5. The app's check for the table is called with the identity and the change.
   It accepts, rejects with a reason, or accepts with some values corrected.
   A check changes only the values of columns the change carries, and
   writes nothing else: the answer carries those columns and no others.
   Accepting, it may also name identities the row is kept from. The
   sender's own identity is never one of them.
6. The row is inserted. Columns the change does not carry take the table's
   defaults. If the table's constraints refuse it, the result is *rejected*.
7. The actor's version goes up by one; the row and every column take it.
   The row has the generation the insert carried, and its key is no
   longer among the deleted keys. The row is kept from those the check
   named and, if it goes with a parent, from those its parent is kept
   from.

For an *update*:

1. If there is no such row, or the row is of another generation than the
   update names, the result is *gone*, whether or not the key is
   among the deleted keys. An update never makes a row.
2. Unknown table or column, a value sent for a counter, or an amount sent
   for a value column: *rejected*.
3. A column that places the row (the table's partition column, a column
   that names the row's parent) is taken out of the change if it carries
   the value the actor holds. If it carries another, the result is
   *rejected*.
4. Each value column whose version on the actor is greater than its base is
   in **conflict**: it was changed after what the device had seen. The
   column's rule decides:
   - *last*: the arriving value stands;
   - *reject*: the column is taken out of the change;
   - a function: the arriving value is replaced by what the app's function
     returns, given the value held and the value arriving.

   A value column not in conflict stands as sent. Counters are never in
   conflict.
5. If no column is left, nothing changes and the result is *applied*.
6. The app's check is called with the identity, the change as it now
   stands, and the row as it is now.
7. The value columns are written and the amounts are added. If the table's
   constraints refuse it, or a sum does not fit a 64-bit integer, the result
   is *rejected*.
8. The actor's version goes up by one and the written columns take it.

For a *delete*:

1. If there is no such row, or the row is of another generation than the
   delete names, nothing changes and the result is *applied*.
2. The app's check is called as for an update.
3. The row and its versions are removed, and with it every row that goes
   with it, and theirs, those kept from the sender among them. No check is
   called for those. The actor's version
   goes up by one and the key is recorded as deleted at it, with the
   generation; the keys of the rows that went with it are not recorded.

## A write of the app's on the server

The app's code in an actor changes a synced table through Mofu
([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
Such a write is applied as a row change of a batch is, with three
differences: there is no check; no column is in conflict, and the value
written stands; an insert of a key among the deleted keys makes the row
and takes the key from among them. The actor makes the generation of a
row it inserts, and an update or a delete is of the row there is. An insert may name identities the row
is kept from, as a check may. It takes versions, is entered in the
change log and is sent to every socket like any other.

## answer

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| version | the actor's version after the batch |
| results | one per row change, in the order of the push |

Each result says:

- the table, the key and the generation of its row change;
- **applied**, **rejected** (with a short reason) or **gone**;
- the **settled values**: what the actor holds, when the change has been
  judged, for the columns the change named, each value column with its
  version. For a rejected delete, every
  column of the row, its arrival, and an *insert* for every row that goes
  with it. For *gone*, or a rejected insert that met no row, none. For an
  applied insert into a table that is paged or divided, the row's arrival
  as well;
- for an insert that **met** an existing row, whatever the result: that it
  did, the row's generation, every column of the row as the actor now
  holds it, its arrival, and an *insert* for every row that goes with it;
- the **conflicts**: the value columns found in conflict ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
  whatever their rule then did.

An answer carries no row that is kept from the sender's identity
([Rows kept from an identity](/docs/spec/receiving#rows-kept-from-an-identity)).

The actor keeps this answer for the client until its next batch.

## What the device does with an answer

It reads each result against the batch's operations for that generation
of the row, and passes over a result whose operations have left the log.
Below, a **later** operation is an unsent one. In one transaction, with its triggers told to
record nothing:

- a result for a row the device now holds under another generation (the
  app deleted the row and made it again, which goes out next; or the row
  was made again elsewhere and has arrived): write nothing and delete
  nothing. This comes before every rule below but the last two. If the
  result is of an insert that *met* a row, the later operations still
  take the row's generation wherever they name the one the insert
  carried: as their row's, as the one an insert was made *after*, or as
  their parent's;

- *applied* or *rejected* update, *applied* insert:
  - for a value column no later operation names, write the settled value
    and its version;
  - for a value column a later operation names (the app has changed it
    again; that change goes out next), leave the value. If the change
    was *applied*, the column is not among the conflicts, and the settled
    value is the value the batch carried, take the settled version;
    otherwise leave the version too;
  - for a counter, write the settled value plus the amounts of the later
    operations, if there are any;
- a row a later operation deletes: write nothing;
- an insert that *met* a row: the row is the actor's, and other devices
  have it. The device's row takes the generation the result carries. So
  does every later operation for the row, and every later insert of a row
  that goes with it, as its parent's generation.
  - *applied*: besides the above, write the rows that go with it, as
    received inserts are written;
  - *rejected*: put the actor's row in place of the device's own. Write
    each column no later operation names, with its version, and the rows
    that go with it. Later operations stay in the log and go out as
    updates;
- applied insert, or an insert that *met* a row, in a table that is paged
  or divided: keep the arrival the result carries.
  - If the device holds the row's partition and the arrival lies outside
    every held range of it, the device adds a range holding that row
    alone. Ordinarily it lies in the head, or touches it and becomes part
    of it; not when the insert met a row made long ago
    ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
    nor when the answer was lost and a new head was named meanwhile.
  - If the device does not hold the row's partition, it does not hold the
    row: once no later operation names it, delete the row and the rows
    that go with it;
- a row that goes with a parent the device does not have, once no later
  operation names it: delete the row and the rows that go with it. The
  device does not hold it;
- *gone*, or a rejected insert that met no row: delete the row, the rows
  that go with it, and their later operations;
- rejected delete: put the row back from the settled values, with its
  generation and its arrival, and the rows that went with it. If the app
  has made the row again meanwhile, write nothing: that insert will meet
  the row;
- remove the batch's operations from the log, set *answered through* to
  the batch's number, and have no batch in flight;
- set the cursor to the answer's version, unless the answer came in welcome
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)); raise
  *seen through* to it in either case.

The cursor may move to the answer's version because the device was caught up
when it pushed and the actor sends everything on a socket in the order it
applied it: every change by others below that version reached the device
before the answer did.

Why a waiting column takes the version in one case only. The later edit
was made on top of the value the batch carried. If the actor took that
value as sent, the edit rests on what the actor now holds, so the column's
version becomes that one. If the column was in conflict, the actor holds
something the device has not seen (the other device's value, or a merge).
The same holds when the app's check corrected the value: the later edit
was made on what was sent, not on what was kept. The version stays, and
the next push meets the rule again: under *reject* an edit made on top of
a refused edit is refused too, and under a function the merge is made
again and loses nothing.

Rejections, *gone* and conflicts are handed to the app with the settled
values.
