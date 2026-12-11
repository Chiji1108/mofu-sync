---
title: "6. On the device"
---

Mofu is given the database the app already has open. It creates its own
tables, prefixed `mofu_`, in it.

## 6.1 Taking the app's changes

For each synced table Mofu creates triggers. When the app writes a row in the
ordinary way, the trigger records it in the same transaction. The app's write
and the record commit together or not at all, whichever library made the
write.

**Waiting changes are marks; a sent batch is values.**

- A trigger records that a row was inserted, that these columns of a row
  were updated, or that a row was deleted. It records no value. Several
  edits to one field are one mark, and nothing is stored twice.
- One thing rides on a mark: for a counter, how much has been added
  (section [5.2](/docs/design/05-when-two-changes-meet#52-counters)).
- Beside the marks Mofu keeps the version of every column it has received
  (section [5.1](/docs/design/05-when-two-changes-meet#51-a-rule-for-each-column)), packed by the row as the server packs them (section [7.3](/docs/design/07-on-the-server#73-what-mofu-does-there)).
  A column the app has edited and not yet had answered keeps
  the version it was edited on, because nothing received is written over
  it.

When Mofu itself writes (applying what the server sent), a flag in its own
table tells the triggers to record nothing. The flag is set and cleared
inside Mofu's write transaction. SQLite lets one transaction write at a
time and shows no other connection what is uncommitted, so no write of the
app's can run under the flag.

## 6.2 Sending

- Each batch has a number, counted up per sync actor. The server remembers the
  last number it applied for each client and applies a batch once, however
  often it is sent.
- One batch is in flight per sync actor at a time. The server's answer says,
  per change, whether it was applied, and carries the values the server holds
  for those columns. Mofu writes those back unless the app has changed the
  column again. That is how a corrected or rejected change returns to the
  device.
- If the answer is lost, the device learns on reconnecting that the batch was
  applied and is given the answer again, before it takes any newer changes.
- Marks and the batch survive the app being closed. A change is lost only if
  the database is.

## 6.3 Receiving

- The device keeps, per sync actor, how far it has received (a cursor). On
  connecting it sends the cursor and gets everything after it, read from the
  sync actor at one moment.
- Received changes and the new cursor are written in one transaction.
- A received value for a column the device has itself changed and not yet had
  answered is skipped: the answer to its own change will carry the settled
  value. A counter is not skipped: the received value is written with this
  device's unanswered additions on top.
- Columns of the device's table that are not synced are never touched, except
  that a row deleted elsewhere is deleted whole.
- If the server is not the one the device last spoke to, the device takes the
  whole sync actor again.
- For a paged table (section [3.6](/docs/design/03-tables#36-tables-too-large-to-hold-whole)) the device also keeps which stretches of
  it are whole, and received changes to rows outside them are passed over.

## 6.4 Turning sync on where there is already data

An app may gain sync after its users have data (an update that adds it), or a
person may sign in on a second device that already has some.

Rows that were there before Mofu's triggers have no marks and would never be
sent. So when a table is first joined to a sync actor, the app chooses:

- **keep**: every row already there is marked as inserted and goes to the
  sync actor, where it merges with what the sync actor has (section [5](/docs/design/05-when-two-changes-meet));
- **replace**: the rows already there are removed and the sync actor's are
  taken.

Mofu never does either without being told.

## 6.5 Noticing

Triggers make sure nothing is missed. They do not tell anyone.

- **The screen.** Mofu writes through the app's own database, so the app's
  library notices as it would any write. With SQLiteData that database is the
  GRDB writer `@FetchAll` already watches. With Room it must be checked that
  writes made this way reach a `Flow`; if they do not, Mofu tells Room which
  tables changed.
- **Mofu itself.** A commit on the app's connection wakes the sender. How
  that hooks into a connection the app owns differs by library and is part of
  each client's work.
- **Other processes** (a widget, an app extension) write through their own
  connection, which Mofu does not hear. Their marks are in the table all the
  same; Mofu sends them when it next looks (on coming to the front, on a
  platform notification). Late, never lost.

## 6.6 Old and new versions of the app

- The app declares a schema number for its synced tables.
- A device does not write columns it does not know, so an old app cannot wipe
  a new column.
- A device that receives a column it does not know drops it. When the app is
  updated and its schema number rises, Mofu takes every sync actor again from
  the start, so the dropped values arrive.
- The server names the oldest schema number it still takes; older apps are
  told to update.

## 6.7 When the app changes its tables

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
  for everyone are changed once, on the server (section [3.5](/docs/design/03-tables#35-changing-the-tables-later)).
- **Marks for what is gone are dropped**: a removed column's, a removed
  table's.
- **A table the app stops naming** loses its triggers and marks. The table
  and its rows are the app's, and stay.
