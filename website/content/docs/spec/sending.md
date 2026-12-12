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

For an *insert*:

1. If the key is among the deleted keys, the result is *gone*. A key the
   actor has forgotten ([Forgetting deleted keys (tombstone expiry)](/docs/spec/actor-state#forgetting-deleted-keys-tombstone-expiry)) is not among them.
2. If there is already such a row, two devices made the same row. The
   change is treated as an *update* of its columns: each value column with
   base 0, each counter's value as an amount.
3. If the table or a column is not one the actor knows, the result is
   *rejected*.
4. The app's check for the table is called with the identity and the change.
   It accepts, rejects with a reason, or accepts with some values corrected.
   A check changes only the values of columns the change carries, and
   writes nothing else: the answer carries those columns and no others.
5. The row is inserted. Columns the change does not carry take the table's
   defaults. If the table's constraints refuse it, the result is *rejected*.
6. The actor's version goes up by one; the row and every column take it.

For an *update*:

1. If there is no such row, the result is *gone*, whether or not the key is
   among the deleted keys. An update never makes a row.
2. Unknown table or column, a value sent for a counter, or an amount sent
   for a value column: *rejected*.
3. Each value column whose version on the actor is greater than its base is
   in **conflict**: it was changed after what the device had seen. The
   column's rule decides:
   - *last*: the arriving value stands;
   - *reject*: the column is taken out of the change;
   - a function: the arriving value is replaced by what the app's function
     returns, given the value held and the value arriving.

   A value column not in conflict stands as sent. Counters are never in
   conflict.
4. If no column is left, nothing changes and the result is *applied*.
5. The app's check is called with the identity, the change as it now
   stands, and the row as it is now.
6. The value columns are written and the amounts are added. If the table's
   constraints refuse it, or a sum does not fit a 64-bit integer, the result
   is *rejected*.
7. The actor's version goes up by one and the written columns take it.

For a *delete*:

1. If there is no such row, nothing changes and the result is *applied*.
2. The app's check is called as for an update.
3. The row and its versions are removed. The actor's version goes up by one
   and the key is recorded as deleted at it.

## A write of the app's on the server

The app's code in an actor changes a synced table through Mofu
([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
Such a write is applied as a row change of a batch is, with three
differences: there is no check; no column is in conflict, and the value
written stands; an insert of a key among the deleted keys makes the row
and takes the key from among them. It takes versions, is entered in the
change log and is sent to every socket like any other.

## answer

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| version | the actor's version after the batch |
| results | one per row change, in the order of the push |

Each result says:

- the table and the key of its row change;
- **applied**, **rejected** (with a short reason) or **gone**;
- the **settled values**: what the actor holds, when the change has been
  judged, for the columns the change named, each value column with its
  version. For a rejected delete, every
  column of the row. For *gone* or a rejected insert, none. For an applied
  insert into a paged table, the row's arrival as well;
- the **conflicts**: the value columns found in conflict ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
  whatever their rule then did.

The actor keeps this answer for the client until its next batch.

## What the device does with an answer

It reads each result against the batch's operations for that row, and
passes over a result for a row whose operations have left the log. Below,
a **later** operation is an unsent one. In one transaction, with its triggers told to
record nothing:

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
- applied insert into a paged table: keep the arrival the result carries.
  If it lies outside every held range, the device adds a range holding
  that row alone. Ordinarily it lies in the head, or touches it and
  becomes part of it; not when the insert met a row made long ago
  ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)),
  nor when the answer was lost and a new head was named meanwhile;
- *gone*, or a rejected insert: delete the row and its later operations;
- rejected delete: put the row back from the settled values;
- remove the batch's operations from the log, set *answered through* to
  the batch's number, and have no batch in flight;
- set the cursor to the answer's version, unless the answer came in welcome
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).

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
