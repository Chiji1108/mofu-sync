---
title: Receiving changes
---

## changes

Sent while catching up, and afterwards whenever the actor applies a change
that did not come from this socket.

| Field | Meaning |
| --- | --- |
| changes | row changes with the values the actor holds, each value column with its version |
| after | the actor's version before these were applied. Not in a message of a restart |
| version | the actor's version once these are applied |
| caught up | set on the last message of catching up |
| heads | with `caught up`: the new head of each paged table that has one ([Catching up](/docs/spec/connecting#catching-up)) |

The sender of a batch does not receive its own changes this way; its answer
carries them.

## What the device does with it

In one transaction, with its triggers told to record nothing:

- *insert* or *update*: write each column, and each value column's
  version with it, skipping
  - any column the device's table does not have,
  - any value column that is waiting,
  - the whole change, if an operation in the log inserts or deletes the
    row.

  A counter is written as the received value plus the amounts of every
  operation in the log for it, in flight and unsent.

  Columns of the device's table that are not synced are left as they are.
  For a row of a paged table, the arrival the insert carries is kept.
- an *update* for a row the device does not have and that is not waiting:
  - in a full table, while catching up: nothing is done. A later entry
    deletes the row;
  - in a full table, once caught up: the device is out of step. It gives
    up this actor's cursor and reconnects;
  - in a paged table, the row is one the device does not hold. Nothing is
    done.
- *delete*: delete the row and its unsent operations. If the batch in
  flight names the row, its answer will say *gone*. A delete of a row the
  device does not have does nothing.
- when the message is marked `caught up`, or when the device was already
  caught up: set the cursor to the message's version.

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

## Asking for a page

A device that has caught up may ask for rows of a paged table it does not
hold.

**page request**:

| Field | Meaning |
| --- | --- |
| request | a number the device chooses, to match the answer |
| table | the paged table |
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
| rows | *inserts*, with the values the actor holds and their versions |
| ranges | the ranges these rows are all of: one, or for *keys* one for each row, holding that row alone |
| gone | the keys asked for that the actor has no row for |

The range reaches as far as the actor looked: down to 0 when no older row
is left, up to the actor's version when no newer one is.

The device writes the rows as [What the device does with it](/docs/spec/receiving#what-the-device-does-with-it) says, in one transaction with
adding the ranges to its held ranges; ranges that touch or overlap become
one. A page is sent in its place among the actor's other messages, so it
holds what the actor held when it was sent, and every later change comes
after it.

A request not answered when the socket closes is asked again by the device
if it still wants the rows.

A device may let go of a held range that is not the head at any time: with
its triggers told to record nothing, it deletes the rows whose arrival lies
in it and that are not waiting, and the range. Nothing is said to the actor. A
row left behind for its operations is one the device no longer holds: once
they are answered the device deletes it too, unless a held range covers it
again by then.
