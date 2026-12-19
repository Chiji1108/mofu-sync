---
title: Confirmed and pending
---

This page describes how a device combines what the server sent with what
the app has changed but the server has not yet confirmed.
[The protocol](/docs/spec) is written on the three rules below, which come
from a [model](#how-it-is-checked) in which they hold.

## Why the earlier design was replaced

In the first version of the protocol, a device's table was a single state
that mixed confirmed values with unanswered edits. Every incoming change
then had to be judged: may it overwrite what is there? There were rules
for a column awaiting an answer, for a skipped change, for the answer
arriving before or after the changes, for a row the device created where
the server already had one, for the rows kept through a full resync, and
for undoing a refused delete. Each rule was that same judgement made for
one case.

Two read-throughs of those rules found eighteen holes. Running the rules
as a small program against random histories found four more within
minutes. Nearly all were of one kind: two parties mixing in a different
order. Each fix added a rule. The goal is a design with fewer rules, not
one that covers more cases.

## Three rules

**1. The app's view is computed, not mixed.**
A device keeps two things: what the server has confirmed, and the outbox of
what the app has changed since. The rows the app reads are the confirmed
state with the outbox applied on top, in order. The device never judges a
received change against an edit. It writes the change into the confirmed
state and recomputes the rows.

**2. One rule for applying a change, used on both sides.**
An insert that finds the row already there is an update of it. An update
or a delete of another generation does nothing. An insert made without
knowledge of a delete does nothing. The server applies a batch by this
rule, permanently. The device applies its own outbox by the same rule, as
a prediction. The same changes, in the same order, under the same rule
cannot produce different results.

One part of the rule belongs to the server alone: how it resolves an
incoming value ([Column strategies](/docs/architecture/conflicts#column-strategies)).
A device takes each of its own values as written. Where the server keeps
a different value, the confirmed row says so, and the prediction yields
to it.

**3. Everything the server sends arrives in one ordered sequence.**
A device's own changes reach it the way everyone's do: in the order the
server applied them. Each message in that sequence also names the last
batch from this device that it includes. So the values and the fact that
they are confirmed arrive together: in one transaction, the device writes
the message into the confirmed state, drops the operations up to that
batch, and recomputes the rows. There is no separate reply to a batch.
The result of each change (applied, rejected and why, gone) travels on
that same message, carries no values, and is sent again on reconnect if
the message was lost.

## What the rules remove

| Earlier rule | Now |
| --- | --- |
| A column awaiting an answer is not overwritten | The change is written to the confirmed state, and the row is recomputed |
| The answer and the changes may arrive in either order | There is one sequence |
| A lost answer is read from the welcome | Catch-up names the last batch and brings the current state of the rows |
| A counter is the received value plus what is unanswered | Rule 1 |
| A rejected change, a row found gone, a refused delete undone | The operation is dropped, and the row is the confirmed one again |
| A full resync keeps waiting rows and asks for them by key | The confirmed state is replaced, and the rows are recomputed |
| A device guesses which of its rows the server already had | It applies its outbox by the server's own rule, and sees |

The rules also give an invariant that can be checked at every moment, not
only once everything has been delivered: the rows the app sees are the
confirmed state with the outbox applied.

## What the rules do not remove

- [Generations](/docs/architecture/conflicts), and whether an insert was
  made with knowledge of a delete.
- A database that connects as someone
  else, taking up a partition, and excluding an identity from rows
  ([Where a row belongs](/docs/architecture/placement)).

## What the model settled

Three things the rules left open were decided by what held when the model
ran.

- **A row lists the generations of the inserts coalesced into it.** When a
  device's insert finds the row already there, the row keeps its
  generation and adds the insert's generation to a list. A change that
  names any of them is a change to that row. So nothing in a device's
  outbox is renamed, and nothing depends on an answer arriving: the edits
  the device made to "its" row land on the row its insert was coalesced
  into. The list costs 8 bytes per coalesced insert, which is rare, and
  it stays with the row when the row is deleted.
- **A batch does not conflict with itself.** A column the batch has
  already written does not count as changed since the edit's base version.
- **An edit made on top of an unanswered edit is judged against that
  edit.** With each device's last batch number, the server stores the
  versions that batch was given. Every message that names a batch carries
  them. While a device has something waiting in its outbox, it keeps those
  pairs and sends them with each push: a column whose version is one of
  them was written by the device itself. A device writing alone therefore
  gets exactly what its app saw, which the model checks. Originally the
  device raised the edit's base version, using the version the confirmed
  row had at that point. It could not do that where it did not hold the
  row: a message written and then edited in a channel that is not open had
  its own edit refused under `rejectConflict`.

- **A device says whose rows it holds.** The server was going to remember
  the identity each database last connected under, and send everything
  again when it changed. The model found the hole: the server remembers
  the new identity as soon as it is told, so if that connection is cut
  before the device has received everything, the next connection looks
  unchanged. The device knows what it holds, so the device says.
- **One message for a batch, and one rule for its number.** Every message
  that names a batch states the last batch applied. The device drops the
  operations up to it. A lost message is handled by that one rule and
  nothing more.
- **A reset, where continuity is lost.** A restored actor is a different
  actor, and an outbox built on the old one is not sent to the new one: it
  is handed to the app. Carrying it over needed rules of its own (base
  versions set to nothing, edits judged as made on nothing). A reset
  needs none ([Reset](/docs/spec/connecting#reset)).
- **A device's database only moves forward.** Given that assumption, a seq
  is a counter, and no clock is read. If the database was set back anyway,
  the server's number for its last batch reveals it
  ([A database set back](/docs/spec/connecting#a-database-set-back)).
- **Starting over sends only the tables held whole.** For the others, a
  device asks for what is held, as it does the first time. And a device
  that was away for a long time is not skipped ahead to the newest page:
  it is sent what changed, or it starts over.
- **Catch-up sends the current state of the rows, and is applied as a
  whole.** It used to send every change again, so a message that its
  author had taken back was sent to a phone that had never had it, and
  then deleted there. Applied one part at a time, the partial result would
  be neither what the device had nor what the actor has: a row received
  before the cut and deleted after it would stay, because at the cursor it
  did not exist. So a device sets parts aside until it has the last one
  ([Catch-up](/docs/spec/connecting#catch-up)).
- **An operation needs no row on the device.** A row that was let go, or
  not fetched again after starting over, is not kept for the sake of the
  operations that name it. They are sent as they are.
- **The actor does not say which life of its parent a row was created on.**
  A device's insert does, because the parent may have been deleted and
  created again in the meantime. But a difference always leaves the device
  with what the actor had, so there the parent under that key is the right
  one.
- **Two rules were dropped as unnecessary**: a tombstone remembering
  which life of its parent it followed (anyone who knows the new parent
  has seen past the delete), and a tombstone not counting against someone
  it excluded.

- **Rows, outbox and actor id belong to one actor.** A device used to be
  reset when it read the welcome of a restored actor, and it kept showing
  the old rows until the new ones arrived. What the app wrote in between
  was based on the old rows and was sent to the new actor, with versions
  that actor had never issued. So the device is now reset in the
  transaction that replaces its rows ([Reset](/docs/spec/connecting#reset)).

And one finding: with the three rules, a device never sends a batch the
server has already applied. It sends only once it has caught up, and
catching up tells it its last batch. The server still refuses a batch
number it has seen, to guard against a message read from a socket that
should have been closed.

## Where the confirmed state is stored

The app has one table, and Mofu adds no column to it. So the confirmed
state is not a second copy of everything.

- A row with no operation in the outbox is its own confirmed row. Nothing
  more is stored.
- For a row the outbox names, Mofu stores the confirmed row alongside it,
  in a Mofu table: the row as it was before the app's first unanswered
  write, captured by the trigger in that write's transaction and kept up
  to date by what arrives. For a row the app created, "no such row" is
  stored the same way.
- When the outbox no longer names the row, Mofu removes that copy.

The space this takes grows with the number of unanswered rows, which is
next to nothing on a device that is online.

## Costs

- A device receives its own changes back. The answer and that part of the
  sequence can be one message, so no extra messages are sent, only larger
  ones.
- A row the outbox names is recomputed each time something arrives for it.

## How it is checked

By a program, before the rules are written down.

- `packages/model` contains the protocol as a small program: an actor, a
  few devices, three tables, a stream with a projection, and steps (a
  write, a message delivered, a socket dropped, an answer lost, a full
  resync, a tombstone expired) taken in a random order chosen by
  fast-check.
- The properties that must hold are listed in
  [What always holds](/docs/architecture/invariants), and what the steps
  represent in [What can go wrong](/docs/architecture/failure-model). Both
  pages say which of them the model covers so far.
- The rules are also broken on purpose, one at a time (a generation not
  checked, a device's own versions not checked, a tombstone ignored), to
  confirm that the checks notice. The last time this was done for all of
  them, there were seventy breaks, and all but one were noticed, by random
  histories or by fixed ones. The exception was in the rules for a
  downstream reader, which have since been replaced. The rules that
  replaced them were broken in seven ways, and all seven are noticed.
- Catch-up is also checked against the simpler approach. Two worlds are
  given the same steps: in one, a device is sent the current state of its
  rows; in the other, it reads every change it missed, one by one. The two
  must be indistinguishable from outside at every step, including the
  pushes that come afterwards and their results. Its rules were broken in
  six ways, and all six are noticed.
- `latestEdit` is checked with every clock correct, where the edit made
  last must win whatever order the edits arrive in, and with wrong clocks,
  where an edit made with knowledge of another must win.
- Devices' databases are also set back at random. A set-back database must
  be detected wherever one operation would be mistaken for another, and
  never where no database was set back. Checking the last seq issued, in
  place of the last batch sent, is not enough, and the checks notice.
- fast-check shrinks a history that breaks one of these to the shortest
  history that still does, and that history becomes a
  [vector](/docs/spec/test-vectors).
- The model has a table held whole, a partitioned and paged table, and a
  table whose rows follow rows of that one; two identities and rows
  that exclude one of them; the app's check refusing a change; full
  resyncs, trimming and tombstone expiry; a device and a server set back
  in time, with the server being told that it was; a database that
  connects as someone else; a push read twice; and the actor reporting a
  stream of its rows through calls that fail, or succeed without saying
  so, and that are read late, more than once and in any order, with
  everything requested again at any moment. It holds over 150,000 random
  histories of each of three mixes. What it leaves out is listed with
  [the protocol's open questions](/docs/spec/open).

Random histories do not prove there is no hole, and the model is one
reading of the pages. It finds what reading does not, and it is run again
after every change.

## Prior art

Other engines arrived at the same first rule.

- **Replicache** keeps confirmed state and pending changes separate, and
  reruns the pending ones on top of each new confirmed state. It learns
  that a change is confirmed from what it pulls, not from the reply to its
  push: the pulled state comes with the number of this client's last
  change that it includes. That is rule 3. Its pending changes are the
  app's own functions. Mofu's are what a trigger recorded (a column set,
  an amount added, a row inserted or deleted), so they can be reapplied in
  SQL without any of the app's code.
- **PowerSync** holds back what it has received while the device has
  changes to send. That is simpler still, and Mofu does not adopt it: a
  device that is offline and still being edited would see nothing of
  anyone else's changes.
- **Syncular** ([its write path](https://syncular.dev/blog/syncular-write-path/))
  keeps the row as it was before each pending write and, when a write
  fails, puts the confirmed row back and reapplies the later writes.
  It does this behind its own write API and refuses writes made in plain
  SQL. Mofu sits under the app's data library, so the triggers must do
  what that API does.
- **cr-sqlite** lets a deleted row be created again by counting a row's
  lives, where Mofu names each life with random bytes. A count would give
  the same name to the same new row created on two devices. It would not
  avoid the renaming when a device creates a row the server already has
  under a later count, and a device would have to remember the count for
  keys it no longer holds. Mofu does not adopt it.

What those engines do not settle for Mofu: telling the app why a change
was refused (Replicache has no word for it; the row simply does not
change), and a row created again under a key that was deleted, with a server
that judges whether the insert knew of the delete.
