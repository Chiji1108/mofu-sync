---
title: Receiving changes
---

Everything the actor sends a device about its rows comes down one line of
**changes** messages, in the order the actor applied it: what other
devices did, what the app did on the server, and what the device's own
batches did. A device that was away is brought up to date by what its rows have come to ([Catch-up](/docs/spec/connecting#catch-up)).

## changes

| Field | Meaning |
| --- | --- |
| changes | row changes, each with its row's generation and the values the actor holds, each value column that was written since the row arrived with its version. A merging column comes as the document the actor holds |
| after | the actor's version before these were applied; the same in every part. Not in a message of a full resync |
| version | the actor's version once these are applied |
| caught up | set on the last message of catch-up, and of a difference the actor reads for this device alone to bring it on from one sent in parts ([In parts](/docs/spec/connecting#in-parts)). Not on a difference sent to the devices as a batch is applied. A device that has seen it once on a socket is caught up for as long as the socket is open, and tells the end of a difference by a message without `more` |
| more | set on a part that is not the last ([In parts](/docs/spec/connecting#in-parts)). The device answers it with *next* |
| batch | where the message names a batch of this client's: its number, and the actor's version before it and after it |
| results | with `batch`, where the actor still keeps it: the change result of each row change of that batch ([Batch result](/docs/spec/sending#batch-result)) |

`batch` is set on the message that carries a batch's changes, when it goes
to the client that sent the batch; and on the
last message of catch-up, where it names the last batch applied from
the client, or 0. Its versions are those the batch's own operations took, wherever it is named: what the app's server wrote in the same
transaction comes after them, and is in conflict with what the device has not yet sent, as another's write is.

A transaction whose row changes are more than a message may hold is sent [in parts](/docs/spec/connecting#in-parts), as catch-up is, with
`batch` on the last alone. The device applies
them in one transaction of its own, and its cursor moves once. So no app sees half of it.

A row that was made in the transaction and is gone by its end is not told of: neither its insert nor its delete, nor any row that
followed it. It was on no device. So a row a message inserts is one the actor held when the message was made.

A message may carry no row change at all: a batch that changed nothing is
still told to its sender, and a message all of whose changes are kept
from a socket is still sent ([Rows that exclude an identity](#rows-that-exclude-an-identity)).

## What the device does with it

A message whose `after` is not the device's cursor does not follow the
last. A socket keeps its order, so this does not happen; a device that
meets it writes nothing, gives up its cursor for the actor and reconnects: it is sent the actor whole.

In one transaction, with its triggers told to record nothing, the device
writes the message into its confirmed rows
([Device state](/docs/spec/device-state)):

- an *insert* is written, with its generation, its versions and its
  arrival version, when the device holds the row:
  - in a table that is neither paged nor partitioned: always;
  - in a table that is paged or partitioned: when the device has a head for
    the row's partition, which it reads from the partition column the
    insert carries. A new row arrives after the cursor, and so in the
    head;
  - a row that follows a parent: when the device has the parent as
    confirmed, once the rest of the message, or of the parts, is taken in.
    The insert names no generation of the parent: the device then has what the
    actor had, so the parent under that key is the one the row was made on.

  Otherwise it is passed over;
- an *update* is written to the confirmed row that is of the generation
  it names: each column, each value column's version with it, skipping
  any column the device's table does not have. A merging column's merge payload
  is merged into the confirmed document, never put in its place. The row adds the
  generation of an insert coalesced into it. For a row the device does not
  have, nothing is done;
- a *delete* removes the confirmed row that is of the generation it
  names, and every row that follows it. For a row the device does not
  have, nothing is done.

Then, in the same transaction:

- it sets its cursor to the message's version, and raises *seen-through version*
  to it;
- if the message names a batch, it settles its outbox
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch));
- it works out again the rows the outbox names, and writes them to the app's
  tables ([What the app sees](/docs/spec/device-state#what-the-app-sees)).
  A row the outbox does not name is written to the app's table as it is
  confirmed.

Nothing received is weighed against what the app has edited. It goes into
the confirmed rows, and the app's rows follow from those and the outbox.

An update that names a new generation of a column was made by a column
restart. The device writes what the column now holds in place of what it
held (it does not merge a document into the old one) and keeps the
generation with the row. From then on:

- an operation in its outbox made on another generation of that column is
  left out of what the app sees. It stays in the outbox, sent or not, and
  leaves it when the actor answers, with *reset*
  ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
  A device takes nothing out on its own: the in-flight batch is settled
  only by its result;
- for a merging column, the document the app edits is of one generation
  of the column. The client gives the app the new document to begin
  again from, and nothing the app wrote into the old one is in a merge
  payload made on the new.

In a table that is neither paged nor partitioned and whose rows follow no
parent, an update for a row the device does not have, or a delete of one, means
the device is out of step. It gives up this actor's cursor and
reconnects.

## Rows that exclude an identity

A row excludes every identity it is not visible to: those its visibility
lists, or all but those it lists ([Terms](/docs/spec/terms)). The actor
sends a socket nothing of a row that excludes its identity: no row
change in a changes message, live or in catch-up, nothing in a
full resync, no row in a page. Asked for by key, such a row is reported among
*gone*.

A changes message whose row changes are all left out is still sent, with
none. Its `after` and `version` follow the last message's, so the
device's cursor moves.

## Asking for a page

A device that has caught up may ask for rows it does not hold, of a table
that is paged or partitioned. A table whose rows follow a parent is not
asked for: its rows come with their parents.

**page request**:

| Field | Meaning |
| --- | --- |
| request | a number the device chooses, to match the answer. It belongs to the socket |
| table | the table |
| partition | for a partitioned table, the partition. Not with *keys* |
| which | one of: the *newest*, *before* an arrival version, *after* one, these *keys* |

- *newest*: the newest rows of the partition.
- *before t*: the newest rows whose arrival version is *t* or less.
- *after t*: the oldest rows whose arrival version is greater than *t*.
- *keys*: the rows with these keys and no others, wherever they lie. This is
  how rows found some other way (a search the app ran on its own server)
  are brought in.

How many rows come is the actor's to say. It reads no more of a partition than
its page size, and a page is no larger than a message may be.

**page**:

| Field | Meaning |
| --- | --- |
| request | the request's number |
| rows | *inserts*, with the values the actor holds and their versions, each followed by an *insert* for every row that follows it |
| ranges | the ranges these rows are all of, each with its partition: one, or for *keys* one for each row, holding that row alone |
| version | the actor's version when the page was read |
| gone | the keys asked for that the actor has no row for |

The range of the *newest* and of *before t* starts where the actor stopped looking: at the arrival version of the next older
row, or at 0 when there is none. That of the *newest* reaches the actor's version and is the
partition's head; that of *before t* ends at *t*. The range of *after t* starts at *t*, and ends before the arrival version of the next newer
row; when there is none it reaches the actor's version, and is the head. A *t* that is greater than the actor's version is taken as that version, so
such a range too is the head's.

The page size bounds the rows the actor reads, not the rows it sends: of the
rows it read, it sends those visible to the socket's identity. So a page
may hold few rows or none, and its range is the
same as if every row had been sent. A device that wants more asks again
from where the range starts, or ends; an empty page is not the end of a partition,
which only a range that starts at 0, or the head, is. A key that is neither among the rows nor among
*gone* did not fit, and is asked for again.

The device writes the rows into its confirmed rows, whether or not it has
a head for their partition, in one transaction with adding the ranges to
its held ranges; ranges of one partition that touch or overlap become
one. A page is sent in its place among the actor's other messages, so its
`version` is the device's cursor, it holds what the actor held then, and
every later change comes after it.

### A page that comes between parts

While the actor is sending a device [parts](/docs/spec/connecting#in-parts) a request is answered as at any other time, with the
rows as they are now. The device is not there yet: the `version` of the page is greater than its cursor. So it keeps the page aside, and takes
it in with the first changes message that brings the cursor to that version or past it, in the one transaction, the page first:

- **The ranges are added, and the rows written whose arrival version is no greater than the cursor was.** A row that arrived
  since is left out. The changes have it as an insert if it is still there; if it has gone again they say nothing of it, as
  of no row that came and went, and the device would keep it for good.
- **Then the changes are made.** They say what each row has come to since the cursor, so they may be made on a row that is already as
  the page had it, or part of the way. An insert is kept where its arrival version is in a range the device now holds: in the head, or in
  one that the page brought.

There is always such a message: a difference ends at the version the actor was at when it began, and the next, which
begins when that one ends, is of a moment after the page was read. So a page comes however much is written, and no
later than the second difference from when it was asked for.

### What is asked for

What the app wants is kept on the device ([Device state](/docs/spec/device-state)), and what
to ask for follows from that and the held ranges alone, on whatever socket:

- for a wanted partition with no head, the *newest*;
- for one of a full table whose head does not start at 0, *before* the start of the head;
- for one of a paged table, *before* and *after* each place the app asked to read on from, until what is held reaches on from there;
- the keys the app asked for that have not come.

A device asks for one thing once on a socket. A request not answered when the socket closes is
asked again on the next, if it is still wanted, and the actor keeps nothing of what any device
holds or wants.

A place is an arrival version. An app that says no place means the start of the head, as it is then, and not the oldest row held: a row brought in by
its key may be held alone, far behind it. When the head reaches such a row the two ranges become one.

## Taking up a partition

A device that has caught up takes up a wanted partition by asking for the
*newest* of it. The page's range is the partition's head,
and the device holds the partition from then on. A page of a partition
the device no longer wants is passed over.

Until the page arrives the device passes over inserts into the partition,
as for any it does not hold. The page is sent in its place among the
actor's other messages, so no insert falls between the two.

A full resync drops the ranges and keeps what is wanted: of a paged table the device
then holds the newest page again, and what had been asked for and had not come. From [another actor](/docs/spec/connecting) than the one synced
with the places are dropped too, since they are versions of the old one's.

## Letting go

A device may let go of a held range that is not a head at any time, and
of a whole partition, its head with it, which it then no longer wants. It
removes the range, the confirmed rows whose arrival version lies in it and in no
other held range, and the rows that follow them. Nothing is said to the
actor.

Operations in the outbox for those rows stay, and are sent: an operation
needs no row on the device. The app no longer sees the rows, as it does
not see their neighbours.

A device's own insert into a partition it does not hold, or of a row that
follows a parent it does not have, is seen by the app while it is in
the outbox. Once confirmed it is not a row the device holds.
