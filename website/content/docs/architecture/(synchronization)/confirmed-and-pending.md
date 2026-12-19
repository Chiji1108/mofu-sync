---
title: Confirmed and pending
---

How a device puts together what the server sent and what the app has
changed and not yet had confirmed. [The protocol](/docs/spec) is written
on the three rules below, from a [model](#how-it-is-checked) in which
they hold.

## Why the older way was left

In the protocol as it first stood, a device's table was one state in which
confirmed values and unanswered edits are mixed. Everything that arrives
must then be judged: may this be written over what is there? The rules
for a column that is waiting, for a change that is skipped, for the answer
arriving before or after the changes, for a row the device made meeting
one the server had, for the rows kept through a full resync, for undoing
a delete that was refused: each is that judgement made for one case.

Read for holes twice, those rules gave up eighteen. Run as a small
program against random histories, they gave four more in minutes. Nearly
all were of one kind: two parties mixing in a different order. Mending
each added a rule. A design with fewer rules is wanted, not one with more
cases covered.

## Three rules

**1. What the app sees is worked out, not mixed.**
A device keeps two things: what the server has confirmed, and the outbox of
what the app has changed since. The rows the app reads are the confirmed
state with the outbox applied on top, in order. Nothing received is judged
against an edit; it goes into the confirmed state, and the rows are
worked out again.

**2. One rule for applying a change, used on both sides.**
An insert that finds the row there is an update of it. An update or a
delete of another generation does nothing. An insert made without knowing
of a delete does nothing. The server applies a batch by this rule, for
good. The device applies its own outbox by the same rule, as a forecast. The
same changes in the same order by the same rule cannot come out apart.

One part of the rule is the server's alone: what it makes of a value
that arrives ([Column strategies](/docs/architecture/conflicts#column-strategies)).
A device takes each of its own values as written. Where the server keeps
another, the confirmed row says so, and the forecast gives way to it.

**3. Everything the server sends comes down one line.**
A device's own changes reach it as everyone's do: in the order the server
applied them. Each message in that line also says the last batch of this
device's that it includes. So the values and the news that they are
confirmed arrive together: in one transaction the device writes the
message into the confirmed state, drops the operations up to that batch,
and works the rows out again. There is no answer to a batch. The result
of each change (applied, rejected and why, gone) rides on that same
message, carries no values, and is told again on reconnecting if the
message was lost.

## What this takes away

| The older rule | Here |
| --- | --- |
| A waiting column is not written over | Written to the confirmed state; the row is worked out again |
| The answer and the changes may arrive in either order | There is one line |
| A lost answer is read from the welcome | Catch-up names the last batch, and brings what the rows have come to |
| A counter is the received value plus what is unanswered | Rule 1 |
| A rejected change, a row found gone, a refused delete undone | The operation is dropped; the row is the confirmed one again |
| A full resync keeps waiting rows and asks for them by key | The confirmed state is replaced; the rows are worked out again |
| A device guesses which of its rows met the server's | It applies its outbox by the server's own rule, and sees |

It also gives something to check at every moment, not only once
everything has been delivered: the rows the app sees are the confirmed
state with the outbox applied.

## What it does not take away

- [Generations](/docs/architecture/conflicts), and whether an insert was
  made knowing of a delete.
- A database that connects as someone
  else, taking up a partition, and excluding an identity from rows
  ([Where a row belongs](/docs/architecture/placement)).

## What the model settled

Three things the rules left open, decided by what held when run.

- **A row lists the generations of the inserts coalesced into it.** When a
  device's insert finds the row there, the row keeps its generation and
  adds the insert's to a list. A change that names any of them is a
  change to that row. So nothing in a device's outbox is renamed, and
  nothing depends on an answer arriving: the edits the device made to
  "its" row land on the row its insert met. The list costs 8 bytes for
  each insert coalesced into the row, which is rare, and follows the row when
  it is deleted.
- **A batch is not in conflict with itself.** A column the batch has
  already written is not counted as changed since the edit's base version.
- **An edit made on top of an unanswered edit is judged against that
  edit.** The server keeps, with each device's last batch number, the
  versions that batch took. Every message that names a batch carries
  them. While something waits in its outbox a device keeps those pairs, and sends them with each push: a
  column whose version is one of them was written by the device itself. A device
  writing alone therefore gets exactly what its app saw, which the model
  checks. At first the device raised the edit's base version, by the version the confirmed row then had. It
  could not where it did not hold the row: a message written and edited in a channel that is not open was
  refused its own edit under `rejectConflict`.

- **A device says whose rows it holds.** The server was to remember the
  identity each database last connected under, and send the whole again
  when it changed. The model found the hole: the server remembers the
  new identity as soon as it is told, and if that connection is cut
  before the device has taken the whole, the next one looks unchanged.
  The device knows what it holds, so it says.
- **One message for a batch, and one rule for its number.** Every message
  that names a batch says the last batch applied. The device drops the
  operations up to it. A lost message is that one rule and nothing more.
- **A reset, where continuity is lost.** An actor restored is another
  actor, and an outbox made on the old one is not sent to the new: it is
  handed to the app. Carrying it over needed rules of its own (base
  versions set to nothing, edits judged as made on nothing); a reset
  needs none ([Reset](/docs/spec/connecting#reset)).
- **A device's database only moves forward.** With that taken for
  granted, a seq is a counter, and no clock is read. Where it was set back
  all the same, the server's number for its last batch says so
  ([A database set back](/docs/spec/connecting#a-database-set-back)).
- **Starting over sends only the tables held whole.** Of the others a
  device asks for what is held, as it does the first time. And a device
  away for long is not skipped ahead to the newest page: it is sent what
  changed, or it starts over.
- **Catch-up sends what the rows have come to, and is taken in whole.** It sent
  every change again, so a message taken back was sent to a phone
  that had never had it, and then deleted there. Taken in a part at a time, what has
  come so far would be neither what the device had nor what the actor
  has: a row taken in before the cut and deleted after it would stay,
  since at the cursor it was not there. So a device sets parts aside until it has the last ([Catch-up](/docs/spec/connecting#catch-up)).
- **An operation needs no row on the device.** A row let go, or not
  taken again after starting over, is not kept for the operations that
  name it. They are sent as they are.
- **The actor does not say which life of its parent a row was made on.** A device's insert does, since the parent may
  have been deleted and made again meanwhile. But a difference always leaves the device with what the actor had, so there
  the parent under that key is the right one.
- **Two rules were dropped as not needed**: a tombstone remembering
  which life of its parent it followed (whoever knows the new parent has
  seen past the delete), and a tombstone not counting against someone
  it excluded.

- **Rows, outbox and actor id are of one actor.** A device was reset as it read the welcome of an actor that had been
  restored, and kept showing the old rows until the new ones came. What the app wrote in between was made on the old rows and was sent
  to the new actor, with versions that actor had never given. So the device is reset in the transaction that replaces its rows
  ([Reset](/docs/spec/connecting#reset)).

And one thing found: with the three rules, a device never sends a batch
the server has applied. It sends only once caught up, and catching up
tells it its last batch. The server still refuses a batch number it has
seen, for a message read from a socket that should have been closed.

## Where the confirmed state is kept

The app has one table, and Mofu adds no column to it. So the confirmed
state is not a second copy of everything.

- A row with no operation in the outbox is its confirmed self. Nothing more
  is kept.
- For a row the outbox names, Mofu keeps the confirmed row beside it, in a
  table of its own: the row as it was before the app's first unanswered
  write, taken by the trigger in that write's transaction, and brought up
  to date by what arrives. "No such row" is kept the same way, for a row
  the app made.
- When the outbox no longer names the row, that copy is removed.

The room this takes follows the rows not yet answered, which is next to
nothing on a device that is online.

## What it costs

- A device receives its own changes back. The answer and that stretch of
  the line can be one message, so no more messages are sent, only more in
  the one.
- A row the outbox names is worked out again each time something arrives
  for it.

## How it is checked

By a program, before it is written as rules.

- `packages/model` holds the protocol as a small program: an actor, a
  few devices, three tables, a stream with a projection, and steps (a write, a message delivered, a
  socket dropped, an answer lost, a full resync, a tombstone expired)
  taken in an order chosen at random by fast-check.
- What must hold is on [What always holds](/docs/architecture/invariants),
  and what the steps stand for on
  [What can go wrong](/docs/architecture/failure-model). Both say which
  the model covers so far.
- The rules are also broken on purpose, one at a time (a generation not
  looked at, a device's own versions not looked at, a tombstone ignored), to see that the
  checks notice. When it was last done for all of them there were seventy, and all but one were noticed, by
  random histories or by fixed ones. That one was in the rules of a reader downstream, which have since been replaced. Those
  that took their place were broken in seven ways, and all are noticed.
- Catch-up is also checked against the plainer way. Two worlds are given
  the same steps: in one a device is sent what its rows have come to, in
  the other it reads every change it missed, one by one. They must not be
  told apart from outside at any step, the pushes after it and what
  became of them included. Of six breaks of its rules, all are noticed.
- `latestEdit` is checked with every clock right, where the edit made last
  must stand in whatever order edits arrive, and with clocks that are
  wrong, where one made knowing of another must.
- Devices' databases are set back at random too. One must be found
  wherever an operation would be taken for another, and never where
  no database was set back. Looking at the last seq given, in place
  of the last batch sent, is not enough, and the checks notice.
- A history that breaks one of these is cut down by fast-check to the
  shortest that still does, and that history becomes a
  [vector](/docs/spec/test-vectors).
- The model has a table held whole, a table partitioned and paged, and a
  table whose rows follow rows of that one; two identities and rows
  that exclude one; the app's check refusing a change; full resyncs, trimming
  and tombstone expiry; a device and a server set back in time, the server being told that it was; a database that connects as someone
  else; a push read twice; and the actor telling a stream of its rows, through calls that fail or succeed unsaid, read late, again
  and in any order, with everything asked for again at any moment.
  It holds over 150,000 random histories of each of three mixes. What it leaves out is listed with
  [the protocol's open questions](/docs/spec/open).

Random histories do not prove there is no hole, and the model is one
reading of the pages. It finds what reading does not, and it is run again
after every change.

## Where this comes from

Other engines reached the same first rule.

- **Replicache** keeps confirmed state and pending changes apart, and
  runs the pending ones again on top of each new confirmed state. It
  learns that a change is confirmed from what it pulls, not from the
  reply to its push: the pulled state comes with the number of the last
  change of this client's that it includes. Rule 3 is that. Its
  pending changes are the app's own functions. Mofu's are what a trigger
  recorded (a column set, an amount added, a row inserted or deleted),
  so they can be applied again in SQL with none of the app's code.
- **PowerSync** holds back what it has received while the device has
  changes to send. That is simpler still, and not taken: a device that is
  offline and still being edited would see nothing of anyone else's.
- **Syncular** ([its write path](https://syncular.dev/blog/syncular-write-path/))
  keeps the row as it was before each pending write and, when a write
  fails, puts the confirmed row back and applies the later ones again.
  It does this behind its own call for writing and refuses writes made
  in plain SQL. Mofu sits under the app's data library, so the triggers
  must do what that call does.
- **cr-sqlite** lets a deleted row be made again by counting a row's
  lives, where Mofu names each life with random bytes. A count would give
  two devices that make the same new row the same name for it. It would
  not spare the renaming when a device makes a row the server already
  has under a later count, and a device would have to remember the count
  of keys it no longer holds. Not taken.

What those do not settle for Mofu: telling the app why a change was
refused (Replicache has no word for it; the row simply does not change),
and a row made again under a key that was deleted, with a server that
judges whether the insert knew of the delete.
