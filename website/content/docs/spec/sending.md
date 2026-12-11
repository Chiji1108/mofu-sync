---
title: Sending changes
---

## push

Once caught up and with no batch in flight, the device turns its waiting
marks into a batch. In one transaction it takes the next batch number, reads
the current values of the marked rows and value columns from the app's
tables, takes each value column's base from the column versions (0 where
there is none) and the counters' amounts from the marks, writes down the
push message and removes the waiting marks. Then it sends
the message:

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| changes | the row changes, in the order the app first touched the rows |

The message is never rebuilt. Sent again, it is the same bytes.

If the app changes something the batch names while it is in flight, that is
a new waiting mark and goes out with the next batch.

## What the actor does with a batch

Let *n* be the last batch applied from this client.

- batch = *n*: send the kept answer again; apply nothing.
- batch > *n*: apply it, as below.
- batch < *n*: the device is out of step. Close the socket.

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

## answer

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| version | the actor's version after the batch |
| results | one per row change, in the order of the push |

Each result says:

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

It reads the results against the push message it wrote down. In one
transaction, with its triggers told to record nothing:

- *applied* or *rejected* update, *applied* insert:
  - for a value column with no waiting mark, write the settled value and
    its version;
  - for a value column the row has a waiting mark for (the app has changed
    it again; that change goes out next), leave the value. If the change
    was *applied*, the column is not among the conflicts, and the settled
    value is the value the batch carried, take the settled version;
    otherwise leave the version too;
  - for a counter, write the settled value plus the waiting amount, if
    there is one;
- a waiting mark that deletes the row: write nothing;
- applied insert into a paged table: keep the arrival. It is the answer's
  version, inside the head, unless the insert met a row that was already
  there ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
  Then the arrival is that row's, and if it lies outside every held range
  the device adds a range holding that row alone;
- *gone*, or a rejected insert: delete the row and its waiting marks;
- rejected delete: put the row back from the settled values;
- remove the batch in flight;
- set the cursor to the answer's version, unless the answer came in welcome
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).

The cursor may move to the answer's version because the device was caught up
when it pushed and the actor sends everything on a socket in the order it
applied it: every change by others below that version reached the device
before the answer did.

Why a marked column takes the version in one case only. The waiting edit
was made on top of the value the batch carried. If the actor took that
value as sent, the edit rests on what the actor now holds, so the column's
version becomes that one. If the column was in conflict, the actor holds
something the device has not seen (the other device's value, or a merge).
The same holds when the app's check corrected the value: the waiting edit
was made on what was sent, not on what was kept. The version stays, and the next push meets the rule again: under *reject*
an edit made on top of a refused edit is refused too, and under a function
the merge is made again and loses nothing.

Rejections, *gone* and conflicts are handed to the app with the settled
values. The app may tell the person, or fold a merged value into what it
has open.
