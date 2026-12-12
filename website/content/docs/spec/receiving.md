---
title: Receiving changes
---

## changes

Sent while catching up, and afterwards whenever the actor applies a change
that did not come from this socket.

| Field | Meaning |
| --- | --- |
| changes | row changes, each with its row's generation and the values the actor holds, each value column with its version |
| after | the actor's version before these were applied. Not in a message of a restart |
| version | the actor's version once these are applied |
| caught up | set on the last message of catching up |
| heads | with `caught up`: the new head of each partition that has one ([Catching up](/docs/spec/connecting#catching-up)) |

The sender of a batch does not receive its own changes this way; its answer
carries them. A message may carry no row change at all
([Rows kept from an identity](#rows-kept-from-an-identity)).

## What the device does with it

In one transaction, with its triggers told to record nothing:

- an *update* or a *delete* that names another generation than the one
  the device holds for the row: nothing is done. It is about a row the
  device no longer has.
- an *insert* of a key the device holds under another generation, when no
  operation in the log inserts the generation it holds: the device's row
  is an old one. It is deleted first, as a received *delete* of it would
  delete it, and the app is told which operations that removed.
- *insert* or *update*: write each
  column, and each value column's version with it, skipping
  - any column the device's table does not have,
  - any value column that is waiting,
  - the whole change, if an operation in the log inserts the generation
    the device holds for the key, or deletes the generation the change
    names.

  An insert is written with its generation.

  A counter is written as the received value plus the amounts of every
  operation in the log for it under the generation received, in flight
  and unsent.

  Columns of the device's table that are not synced are left as they are.
  The arrival an insert carries is kept.
- an *insert* of a row the device does not have is passed over whole when
  - its table is divided and the device does not hold the row's
    partition, which it reads from the partition column the insert
    carries; or
  - the row goes with a parent the device does not have.
- an *update* for a row the device does not have, where no operation in
  the log names the generation the update names:
  - in a full table that is not divided and whose rows go with no parent,
    while catching up: nothing is done. A later entry deletes the row;
  - in such a table, once caught up: the device is out of step. It gives
    up this actor's cursor and reconnects;
  - in any other table, the row is one the device does not hold. Nothing
    is done.
- *delete*: delete the row and its unsent operations for that generation,
  and every row that goes with it and theirs. If the batch in flight names one of them, its
  answer will say *gone*. A delete of a row the device does not have does
  nothing.
- when the message is marked `caught up`, or when the device was already
  caught up: set the cursor to the message's version, and raise *seen
  through* to it. No other message raises it.

A device that is caught up and receives a message whose `after` is not its
cursor has missed one. It writes nothing of the message and reconnects;
the change log holds what it missed.

The app sees the actor's state with its own unanswered changes on top:
its own value in a column it has changed, its own additions on a counter.

Skipping a waiting column loses nothing: every operation ends in an
answer, and an answer carries what the actor holds for that column once
the device's own change has been judged.

Adding the amounts in flight counts nothing twice. The actor sends on a
socket in the order it applied, so a value received before the batch's
answer was read before the batch was applied. After the answer nothing is
in flight. On reconnecting, the batch is settled before anything is
received ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).

## Rows kept from an identity

The actor sends a socket nothing of a row kept from its identity: no row
change in a changes message, live or while catching up, nothing in a
restart, no row in a page, no row in an answer. Asked for by key, such a row is reported among
*gone*. A device cannot tell a row kept from it from a row that is not
there.

A changes message whose row changes are all left out is still sent, with
none. Its `after` and `version` follow the last message's, so the
device's cursor moves and the device does not take it for a message it
missed.

## Asking for a page

A device that has caught up may ask for rows it does not hold, of a table
that is paged or divided. A table whose rows go with a parent is not
asked for: its rows come with their parents.

**page request**:

| Field | Meaning |
| --- | --- |
| request | a number the device chooses, to match the answer |
| table | the table |
| partition | for a divided table, the partition. Not with *keys* |
| which | one of: *before* an arrival, *after* an arrival, *around* a key, these *keys* |
| count | how many rows at most; the actor may send fewer than asked |

- *before t*: the newest rows whose arrival is *t* or less.
- *after a*: the oldest rows whose arrival is greater than *a*.
- *around k*: the row with key *k* and the rows nearest it on both sides.
- *keys*: the rows with these keys and no others, wherever they lie. This is
  how rows found some other way (a search the app ran on its own server)
  are brought in.

**page**:

| Field | Meaning |
| --- | --- |
| request | the request's number |
| rows | *inserts*, with the values the actor holds and their versions, each followed by an *insert* for every row that goes with it |
| ranges | the ranges these rows are all of, each with its partition: one, or for *keys* one for each row, holding that row alone |
| gone | the keys asked for that the actor has no row for |

The range reaches as far as the actor looked: down to 0 when no older row
is left, up to the actor's version when no newer one is.

The device writes the rows as [What the device does with it](/docs/spec/receiving#what-the-device-does-with-it) says, passing over none for
its partition, in one transaction with
adding the ranges to its held ranges; ranges of one partition that touch
or overlap become one. A page is sent in its place among the actor's other messages, so it
holds what the actor held when it was sent, and every later change comes
after it.

A request not answered when the socket closes is asked again by the device
if it still wants the rows.

A device may let go of a held range that is not the head at any time: with
its triggers told to record nothing, it deletes the rows whose arrival lies
in it and that are not waiting, the rows that go with them and are not
waiting, and the range. Nothing is said to the actor. A
row left behind for its operations is one the device no longer holds: once
they are answered the device deletes it too, with the rows that go with
it, unless a held range covers it again by then.

## Taking up a partition

A device that has caught up takes up a wanted partition by asking for a
page of it *before* the greatest version there can be. The page's range
reaches up to the actor's version. That range is the partition's head,
and the device holds the partition from then on.

Until the page arrives the device passes over inserts into the partition,
as for any it does not hold. The page is sent in its place among the
actor's other messages, so no insert falls between the two.

- In a full table the device goes on asking *before* the start of the
  range it holds, until the range starts at 0. It then has the whole
  partition.
- In a paged table it asks further only as the app wants older rows.

A wanted partition that is not held when the socket closes, or after a
restart, is taken up again once the device has caught up.

A device may let go of a whole partition at any time, its head with it,
as it lets go of a range. It no longer wants the partition, and passes
over what arrives for it.
