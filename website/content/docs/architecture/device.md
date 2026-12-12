---
title: On the device
---

Mofu is given the database the app already has open. It creates its own
tables, prefixed `mofu_`, in it.

## Capturing the app's changes

For each synced table Mofu creates triggers. When the app writes a row in the
ordinary way, the trigger records it in the same transaction. The app's write
and the record commit together or not at all, whichever library made the
write.

**The device keeps a log of what it has yet to send.**

- A trigger records one operation for each row written: that it was
  inserted, with its values; that these columns were updated, with their
  new values; or that it was deleted. For a counter it records how much
  was added ([Counters](/docs/architecture/conflicts#counters)).
- Every operation has a number of its own, which it keeps for good. The
  server remembers the last number it has applied from each device. That
  is how a change is applied once, even after the app is closed mid-send
  or its database is put back from a backup
  ([Seq](/docs/spec/device-state#seq)).
- Recording and sending are separate. Three edits to one title are three
  operations on the device, and one value sent: the log is combined when a
  batch is made ([How operations combine](/docs/spec/device-state#how-operations-combine)).
- An operation leaves the log when the server has answered it. Until
  then each is kept as it was recorded, so a device offline for weeks
  holds one for each write.
- Beside the log Mofu keeps the version of every column it has received
  ([A rule for each column](/docs/architecture/conflicts#a-rule-for-each-column)), packed by the row as the server packs them ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
  A column the app has edited and not yet had answered keeps
  the version it was edited on, because nothing received is written over
  it.

The device writes more this way than it would by only noting which columns
changed, and holds unsent values twice. That is its own SQLite, on the
person's own machine. What is paid for is the server, and the device's
log adds nothing there: a batch carries one value for each column, however
many operations set it. The server holds the latest state and a short log
of its own ([What Mofu does there](/docs/architecture/server#what-mofu-does-there),
[Cost](/docs/architecture/cost)).

How the log and what the server sent are put together is being changed:
the rows the app reads are to be worked out from the two, not mixed
([Confirmed and pending](/docs/architecture/confirmed-and-pending)).
The rest of this page describes the way that is being left.

When Mofu itself writes (applying what the server sent), a flag in its own
table tells the triggers to record nothing. The flag is set and cleared
inside Mofu's write transaction. SQLite lets one transaction write at a
time and shows no other connection what is uncommitted, so no write of the
app's can run under the flag.

## Sending

- A batch is the log up to some operation, and that operation's number is
  the batch's. The server remembers the last number it applied for each
  client and applies a batch once, however often it is sent.
- One batch is in flight per sync actor at a time. The server's answer says,
  per change, whether it was applied, and carries the values the server holds
  for those columns. Mofu writes those back unless the app has changed the
  column again. That is how a corrected or rejected change returns to the
  device.
- If the answer is lost, the device learns on reconnecting that the batch was
  applied and is given the answer again, before it takes any newer changes.
- The log survives the app being closed. A change is lost only if the
  database is.
- A database put back from a backup may hold operations the server has
  long applied. The numbers show which, and those are dropped, not sent
  again; the device then takes the sync actor whole.

## Receiving

- The device keeps, per sync actor, how far it has received (a cursor). On
  connecting it sends the cursor and gets everything after it: the changes
  the sync actor has kept since, or the whole of it if the device was away
  for longer than they are kept.
- Received changes and the new cursor are written in one transaction.
- A received value for a column the device has itself changed and not yet had
  answered is skipped: the answer to its own change will carry the settled
  value. A counter is not skipped: the received value is written with this
  device's unanswered additions on top.
- Columns of the device's table that are not synced are never touched, except
  that a row deleted elsewhere is deleted whole.
- If the server is not the one the device last spoke to, the device takes the
  whole sync actor again.
- For a paged table ([Partial sync](/docs/architecture/partial-sync)) the device also keeps which stretches of
  it are whole. A received change to a row it does not have is passed over.

## Turning sync on where there is already data

An app may gain sync after its users have data (an update that adds it), or a
person may sign in on a second device that already has some.

Rows that were there before Mofu's triggers are not in the log and would never be
sent. So when a table is first joined to a sync actor, the app chooses:

- **keep**: every row already there is put in the log as inserted and goes to the
  sync actor, where it merges with what the sync actor has ([Conflict resolution](/docs/architecture/conflicts));
- **replace**: the rows already there are removed and the sync actor's are
  taken.

Mofu never does either without being told.

## Noticing

Triggers make sure nothing is missed. They do not tell anyone.

- **The screen.** Mofu writes through the app's own database, so the app's
  library notices as it would any write. With SQLiteData that database is the
  GRDB writer `@FetchAll` already watches. With Room (3.0 and later, which is all Mofu supports) it must be checked
  that writes made this way reach a `Flow`; if they do not, Mofu tells Room
  which tables changed (`InvalidationTracker.refreshAsync`).
- **Mofu itself.** A commit on the app's connection wakes the sender. How
  that hooks into a connection the app owns differs by library and is part of
  each client's work: GRDB and sqlx can tell of every commit; Room cannot,
  and there Mofu watches its log through Room's `InvalidationTracker`.
- **Other processes** (a widget, an app extension) write through their own
  connection, which Mofu does not hear. Their operations are in the log all the
  same; Mofu sends them when it next looks (on coming to the front, on a
  platform notification). Late, never lost.

## Old and new versions of the app

- The app declares a schema number for its synced tables.
- A device does not write columns it does not know, so an old app cannot wipe
  a new column.
- A device that receives a column it does not know drops it. When the app is
  updated and its schema number rises, Mofu takes every sync actor again from
  the start, so the dropped values arrive.
- The server names the oldest schema number it still takes; older apps are
  told to update.

## When the app changes its tables

The app changes its tables with its own migrations, as before. Mofu follows.

- **Each start, Mofu makes its triggers match the tables.** When the app
  names its tables, Mofu reads each one's shape from SQLite and makes its
  triggers again where they differ. So the app migrates first, then names
  its tables, and writes to them only after. Adding a column or a table
  needs nothing else.
- **A migration that removes or rebuilds runs inside a call of Mofu's.**
  The triggers name the columns they watch, and SQLite does not mend a
  trigger when its column goes: on 3.50 the column is dropped and every
  later write to the table fails. So for a migration that drops a column,
  or rebuilds or drops a synced table, Mofu takes its triggers off first
  and puts them back after.
- **What a migration writes inside that call is not sent.** Every device
  runs the same migration; each sending its result would be the same edit
  many times over, some of them over newer values. Values that must change
  for everyone are changed once, on the server ([Changing the tables later](/docs/architecture/tables#changing-the-tables-later)).
- **What the log holds for what is gone is dropped**: a removed column's
  values, a removed table's operations.
- **A table the app stops naming** loses its triggers and its operations in the log. The table
  and its rows are the app's, and stay.
