---
title: "Proposal: a short log on the server"
description: The sync actor keeps the changes messages of a recent period and catches a device up by sending them again. A device older than the log takes the whole actor. Compared with catching up from state.
---

Status: a proposal, not yet part of [the specification](/docs/spec). It
changes how a device is caught up and what a sync actor keeps for that.
How a batch is judged and applied does not change.

## The idea

Sending and receiving, each by what suits it:

| | |
| --- | --- |
| Device to actor | operations, from the device's log |
| What the actor holds | the latest state, the versions of its columns, **and the changes of a recent period** |
| Actor to device | **the log after the device's cursor**; the whole state when the cursor is older than the log |

After each transaction that changes synced tables, the actor already makes
a [changes](/docs/spec/receiving#changes) message and sends it to the other
sockets. The proposal is to keep that message, one row for each
transaction, for a period. Catching up is sending the kept messages again.

## What the actor would keep

- **the log**: for each transaction (a batch applied, or a write of the
  app's on the server), the version it ended at, when it was made, and the
  changes message as it was sent, packed into one value.
- **log start**: the version before the oldest entry kept. It takes the
  place of the floor.

And would keep no longer:

- for each client, the cursor of its last hello and when that was. Nothing
  reads them any more. Today each hello writes them.

The versions of columns stay: a batch is judged against them. The deleted
keys stay too, for one thing only (below).

## How the hard places compare

### Catching up

Now: the actor finds every column whose version is after the cursor and
reads the values from the app's tables. The versions are packed by the
row, so finding them means reading Mofu's record of every row, or keeping
an index that is written with every change. What a reconnect reads grows
with the tables.

Proposed: the actor sends the entries after the cursor, as they are. What
a reconnect reads grows with what changed. The device applies them by the
rules it already has for changes that arrive live, one after another.

A device whose cursor is before *log start* is restarted, as a device
below the floor is today. The actor may also restart a device when the log
after its cursor is longer than the whole would be.

### Deletes

Now: a delete is a row among the deleted keys, with its version, so that
a device catching up can be told of it. It is forgotten when it is older
than the period *and* every client seen within the period has a cursor
past it.

Proposed: a delete is told from the log, like any change. The deleted keys
are kept for one thing: to answer *gone* to a late insert of a deleted
key, so that nothing younger than the period brings a deleted row back.
That is a promise to the app and does not depend on how devices catch up.
They are forgotten by age alone.

### Forgetting

Now: two conditions, the floor, and a record of every client's cursor.

Proposed: entries older than the period are removed, oldest first, and
*log start* moves. One rule, by age (and by size, if the app sets one).
A device that has been away for longer takes the actor whole.

### Paged tables

Now: hello names the device's held ranges, so that the actor can send the
updates that fall inside them. Where more than a page of rows arrived, the
device is given a new head and is left with a gap to fill.

Proposed: hello names no ranges. The log holds every change; the device
already passes over an update or a delete for a row it does not hold. New
rows arrive in order, so the head goes on without a gap. A restart gives
the newest page, as today. Asking for a page reads the state, as today.

The open question of how many ranges hello may carry goes away.

### From one sync actor to another

`since(version)` returns the log after the version, and everything when
the version is before *log start*. Same as for a device.

## What it writes

For one batch that changes *k* rows, of which *d* are deleted:

| | Now | Proposed |
| --- | --- | --- |
| the app's rows | *k* | *k* |
| Mofu's record of each row | *k* | *k* |
| deleted keys, and forgetting them | 2*d* | 2*d* |
| the client's last batch and answer | 1 | 1 |
| the log entry, and removing it | 0 | 2 |
| an index to find what changed, if catching up is not to read every record | *k* | 0 |
| each hello | 1 | 0 |

So: two rows more for each batch, one row less for each connection, and
no index. Which way that falls depends on how many batches a connection
sends, and is to be measured. Removal can be made cheaper by keeping
several entries in one row; not proposed here.

What it keeps: the changes of the period, values included. A large value
written once is held twice until its entry is removed.

## What it costs

- **Room that grows with edits**, up to the period. The principle becomes
  "nothing kept *for good* that grows with edits".
- **A device long away receives every edit in between**, not the latest
  values only. Hence the actor's freedom to restart it.
- **A very large write** (a migration of the app's on the server that
  touches every row) would be one very large entry. Such a write is not
  logged; *log start* moves past it and devices take the actor whole.
- **Two periods to choose**: how long the log is kept, and how long
  deletes are remembered. The second can stay at 90 days; the first should
  be shorter.

## What does not change

- How a batch is judged, applied and answered.
- The messages, but for hello losing `held` and welcome's reasons for
  `restart`.
- What a device keeps.
- Restart, and asking for a page.

## Not yet looked into

- With the log, a row of a full table that is inserted and never edited
  may need no record of Mofu's at all: the version of its insert was only
  read by catching up. That would make an insert one row written, not two.
- The largest entry one row can hold, and what to do with a batch over it.

## Recommendation

Take it. Catching up, deletes and forgetting each lose a rule, hello loses
a field, and a reconnect stops reading in proportion to the tables. The
price is room for a bounded period and two rows written for each batch,
against one saved for each connection. Measure both before the
specification is rewritten: rows written per batch and per connection, and
rows read by a reconnect, with and without the log.
