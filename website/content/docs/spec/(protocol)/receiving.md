---
title: Receiving changes
---

Everything the actor sends a device about its rows comes down one line of
**changes** messages, in the order the actor applied it: what other
devices did, what the app did on the server, and what the device's own
batches did.

## changes

| Field | Meaning |
| --- | --- |
| changes | row changes, each with its row's generation and the values the actor holds, each value column with its version. A merging column of an update comes as the part the actor merged in, not as the document it holds |
| after | the actor's version before these were applied. Not in a message of a restart |
| version | the actor's version once these are applied |
| caught up | set on the last message of catching up |
| batch | where the message names a batch of this client's: its number, and the actor's version before it and after it |
| results | with `batch`, where the actor still keeps it: what became of each row change of that batch ([What became of a batch](/docs/spec/sending#what-became-of-a-batch)) |

`batch` is set on the message that carries a batch's changes, when it goes
to the client that sent the batch, live or while continuing; and on the
last message of catching up, where it names the last batch applied from
the client, or 0.

A message may carry no row change at all: a batch that changed nothing is
still told to its sender, and a message all of whose changes are kept
from a socket is still sent ([Rows kept from an identity](#rows-kept-from-an-identity)).

## What the device does with it

A message whose `after` is not the device's cursor does not follow the
last. A socket keeps its order, so this does not happen; a device that
meets it writes nothing and reconnects.

In one transaction, with its triggers told to record nothing, the device
writes the message into its confirmed rows
([Device state](/docs/spec/device-state)):

- an *insert* is written, with its generation, its versions and its
  arrival, when the device holds the row:
  - in a table that is neither paged nor divided: always;
  - in a table that is paged or divided: when the device has a head for
    the row's partition, which it reads from the partition column the
    insert carries. A new row arrives after the cursor, and so in the
    head;
  - a row that goes with a parent: when the device has the parent as
    confirmed, under the generation the insert names.

  Otherwise it is passed over;
- an *update* is written to the confirmed row that is of the generation
  it names: each column, each value column's version with it, skipping
  any column the device's table does not have. A merging column's part
  is merged into the confirmed document, never put in its place. The row adds the
  generation of an insert that met it. For a row the device does not
  have, nothing is done;
- a *delete* removes the confirmed row that is of the generation it
  names, and every row that goes with it. For a row the device does not
  have, nothing is done.

Then, in the same transaction:

- it sets its cursor to the message's version, and raises *seen through*
  to it;
- if the message names a batch, it settles its log
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch));
- it works out again the rows the log names, and writes them to the app's
  tables ([What the app sees](/docs/spec/device-state#what-the-app-sees)).
  A row the log does not name is written to the app's table as it is
  confirmed.

Nothing received is weighed against what the app has edited. It goes into
the confirmed rows, and the app's rows follow from those and the log.

In a table that is neither paged nor divided and whose rows go with no
parent, an update or a delete for a row the device does not have means
the device is out of step. It gives up this actor's cursor and
reconnects.

## Rows kept from an identity

The actor sends a socket nothing of a row kept from its identity: no row
change in a changes message, live or while catching up, nothing in a
restart, no row in a page. Asked for by key, such a row is reported among
*gone*.

A changes message whose row changes are all left out is still sent, with
none. Its `after` and `version` follow the last message's, so the
device's cursor moves.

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
| version | the actor's version when the page was read |
| gone | the keys asked for that the actor has no row for |

The range reaches as far as the actor looked: down to 0 when no older row
is left, up to the actor's version when no newer one is.

The device writes the rows into its confirmed rows, whether or not it has
a head for their partition, in one transaction with adding the ranges to
its held ranges; ranges of one partition that touch or overlap become
one. A page is sent in its place among the actor's other messages, so its
`version` is the device's cursor, it holds what the actor held then, and
every later change comes after it.

A request not answered when the socket closes is asked again by the device
if it still wants the rows.

## Taking up a partition

A device that has caught up takes up a wanted partition by asking for a
page of it *before* the greatest version there can be. The page's range
reaches up to the actor's version. That range is the partition's head,
and the device holds the partition from then on. A page for a partition
the device no longer wants is passed over.

Until the page arrives the device passes over inserts into the partition,
as for any it does not hold. The page is sent in its place among the
actor's other messages, so no insert falls between the two.

- In a full table the device goes on asking *before* the start of the
  range it holds, until the range starts at 0. It then has the whole
  partition.
- In a paged table it asks further only as the app wants older rows.

A wanted partition that is not held when the device has caught up, on a
new socket or after a restart, is taken up then.

## Letting go

A device may let go of a held range that is not a head at any time, and
of a whole partition, its head with it, which it then no longer wants. It
removes the range, the confirmed rows whose arrival lies in it and in no
other held range, and the rows that go with them. Nothing is said to the
actor.

Operations in the log for those rows stay, and are sent: an operation
needs no row on the device. The app no longer sees the rows, as it does
not see their neighbours.

A device's own insert into a partition it does not hold, or of a row that
goes with a parent it does not have, is seen by the app while it is in
the log. Once confirmed it is not a row the device holds.
