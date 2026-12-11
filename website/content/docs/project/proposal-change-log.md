---
title: "Proposal: a change log on the device"
description: Keep the app's changes on the device as a log of operations, and send them compacted. Compared with the waiting marks of the current draft.
---

Status: a proposal, not yet part of [the specification](/docs/spec). It
changes what a device keeps and how it builds a batch. The actor keeps what
it keeps now, and what it writes for a change does not grow.

## The idea

**The device keeps much; the actor keeps little.** What the actor writes
and holds is paid for by whoever runs the app. What the device writes is in
the person's own SQLite, and costs nobody a bill. So the two need not be
alike.

| Part | Now | Proposed |
| --- | --- | --- |
| Recording a change on the device | a mark: this column changed | an operation: this column went from this value to that |
| What waits to be sent | marks, without values | a log of operations (an outbox) |
| A batch | current values read from the tables, written down as a message | a stretch of the log, compacted when sent |
| What the actor stores | the latest state | the same |
| What the actor keeps beside it | versions per column | the same |
| Receiving | state | the same |
| Large tables | paged | the same |

Recording a change and sending it become two separate things. Three edits
to one title are three operations on the device and one write on the actor.

## What the device would keep

In place of the waiting marks, the batch in flight and the batch number:

- **the log**: one **operation** for each row the app's write touched.
  - **seq**: a number greater than every seq before it on this device, and
    not less than the device's clock in microseconds.
  - **transaction**: a number shared by the operations of one transaction
    of the app's.
  - the table, the key, and insert, update or delete;
  - for each value column an update changed: the value before, the value
    after, and the **base**, the version the device held for the column
    when the operation was recorded, or the seq of the device's own earlier
    operation on that column if one is still in the log;
  - for each counter: the amount added;
  - for an insert, every synced column's value; for a delete, the row as it
    was.
- **sent through**: the seq of the last operation in the batch in flight,
  or nothing.
- **answered through**: the seq of the last operation the actor has
  answered.

The column versions, the cursor, the arrivals and the held ranges stay as
they are.

## How the hard places compare

### An edit made while a batch is in flight

Now: the batch in flight is a message written down, and what it names
"counts as marked". An edit to one of its columns makes a new mark that
must be kept apart from it.

Proposed: the batch is the operations up to *sent through*. A later edit is
an operation after it. Nothing is special.

### Building a batch

Now: read the current values of every marked column from the app's tables,
and write the message down so that it can be sent again as the same bytes.

Proposed: take the operations from *answered through* to the end of the
log, and compact them: for a value column the last value and the first
base; for a counter the sum; an insert followed by updates is an insert of
the row as the last of them left it; an insert followed by a delete is
nothing. The message is not stored. It can be built again from the same
stretch of the log, and the batch's number is its last seq.

The rules for combining are the ones the marks follow today. They move
from the moment of writing to the moment of sending.

### Receiving while the device has changes of its own

Now: a received value for a marked column is skipped, value and version,
and the version left behind doubles as the edit's base.

Proposed: **rebase**. Write what the actor sent, value and version, as if
the device had no changes of its own; then, in the same transaction, apply
the device's unanswered operations on top. The app sees one change. The
device is always "the actor's state, plus my operations", and two things
that were one are apart: the version a column holds is what the device has
*seen*; the base in an operation is what the edit was *made on*.

This also fixes a hole in the current draft. If the app's check corrects a
value (100 sent, 80 kept) and the app has edited again in between (110),
the draft moves the base of the waiting edit to the version of 80, a value
that edit never saw. With bases in the operations, the later operation's
base is the earlier operation. When the answer comes it becomes the settled
version only if the actor kept the value as sent; otherwise it becomes the
version the earlier operation was based on, and the next push meets the
column's rule.

### A database restored from a copy

Now: the device cannot tell which of its waiting changes the actor already
applied. It sends them all again, and an amount added to a counter is added
twice.

Proposed: an operation keeps its seq for life, so the same operation has
the same seq in the copy and in the database the copy was made from. The
actor remembers the last seq it applied from this client. On connecting, a
device that finds this number greater than its own *answered through*, with
no batch of that number in flight, knows it was restored. Then:

- every operation at or below the actor's number was applied before, and
  is dropped;
- every operation above it was never sent, and stays;
- the device takes the whole actor again and rebases what stayed.

Nothing is applied twice. What makes the first two lines true is that an
operation written after the restore cannot have a seq the lost database
already used, and that is why seq follows the clock. A device whose clock
was set back before a restore could still collide; then an operation
written after the restore is dropped as if applied. The app is told of
every restore and of what was dropped.

### A row of a paged table that has changes of its own

The same in both. A row with unanswered operations is kept through a
restart, and asked for by key if it lies outside every held range.

## What else it gives

- **Transactions.** Operations carry their transaction, so a batch can say
  which changes were written together. Whether the actor should then apply
  them all or none is still [open](/docs/spec/open), but it becomes
  possible.
- **The value before.** A rejected change can be undone at once, an app can
  show "yours and theirs", and it can build undo on the log.
- **Something to read.** What is waiting, in what order, with what values,
  is a table one can query.

## What it costs

- **Writes on the device.** Every write of the app's also writes an
  operation with its values. With marks, a second edit to a marked column
  writes nothing.
- **Room on the device.** Unanswered values are held twice, in the app's
  table and in the log. A device long offline holds a long log. Operations
  that are not in flight may be compacted in place (same rules as for
  sending), which bounds it at the size the marks would have had, plus
  values.
- **Heavier triggers.** A trigger must record the old and new value of each
  column that changed. To be tried on all three libraries before this is
  taken.

## What does not change

- The actor's tables, its versions, and how many rows it writes for a
  change.
- The messages, but for the batch's number being a seq.
- Catching up, paged tables, forgetting deleted keys.

## Recommendation

Take it. The specification gets shorter in the places that were hardest to
get right (the batch in flight, the marked column, the restored copy), one
real hole closes, and the price is paid only on the device. Before the
specification is rewritten, the triggers should be tried, and the cost of
an app's write with and without them measured.
