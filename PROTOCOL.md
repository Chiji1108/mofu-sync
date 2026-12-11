# Mofu Sync: protocol

Status: draft of protocol version 1. Nothing is implemented, and no vectors
exist yet. Section 11 lists the cases the vectors must cover.

This document says what a device and an actor say to each other and what each
must do on hearing it. How a device finds an actor, and how the actor learns
who is calling, belong to the app. The reasons behind the rules are in
[DESIGN.md](DESIGN.md).

## 1. Terms

- **Actor**: a sync actor (DESIGN.md, section 2): one stateful actor on the
  server, the tables in it and the order of the changes made to them.
- **Device**: one SQLite database of the app, on one machine. It has a
  **client id**, 16 random bytes made when Mofu's tables are first created
  and never changed.
- **Value**: what SQLite stores: null, a 64-bit integer, a 64-bit float, text
  (UTF-8) or a blob.
- **Key**: the value of a table's primary key. Version 1 takes single-column
  keys only.
- **Row change**: a table's name, a row's key, and one of
  - **insert**, with every synced column of the row and its value;
  - **update**, with some of the row's columns and their values;
  - **delete**.

Everything a device keeps is kept per actor. A row is named by its actor, its
table and its key; marks, batches and cursors of different actors never mix.

## 2. What the actor keeps

Beside the app's tables, in the same database:

- **version**: a counter, 0 in a new actor. Every row change the actor
  applies takes the next number.
- **row versions**: for each row, the version at which it was inserted.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **deleted keys**: for each deleted row, its table, key and the version of
  the delete. Version 1 never forgets one.
- **clients**: for each client id, the number of the last batch applied from
  it and the answer that was sent.

## 3. What the device keeps

In the app's database, for each actor it syncs:

- **cursor**: the version up to which it has everything. 0 at first.
- **waiting marks**: what the app has changed and Mofu has not yet sent. A
  mark names a row and says one of: the row was inserted; these columns were
  updated; the row was deleted. A mark holds no values.
- **the batch in flight**, if there is one: its number, and the exact push
  message that was sent, values included. At most one batch is in flight per
  actor. The rows and columns it names count as marked until it is answered.
- **batch number**: counted up from 1 per actor.

How the waiting marks combine:

- an update to a row with a waiting insert adds nothing: the insert will
  carry the row as it is when sent;
- a delete replaces the row's waiting update marks;
- a delete of a row with a waiting insert removes both: the actor never
  heard of the row.

## 4. Connecting

The device opens a WebSocket to the actor. The app's own request (its URL,
its credentials) decides which actor and which identity; an actor that will
not have this identity refuses the request before any message is sent.

### 4.1 hello

The device's first message.

| Field | Meaning |
| --- | --- |
| protocol | 1 |
| schema | the app's schema number for its synced tables |
| client | the client id |
| cursor | the device's cursor for this actor |
| in flight | the number of the batch in flight, or 0 |

### 4.2 welcome or refuse

The actor answers with one of:

- **refuse**, and closes. The reason is one of: the protocol version is not
  one it speaks; the schema number is older than the oldest it takes (the
  app must be updated).
- **welcome**:

| Field | Meaning |
| --- | --- |
| version | the actor's version now: the mark up to which catching up reaches |
| last batch | the number of the last batch applied from this client, 0 if none |
| answer | the kept answer, when hello's `in flight` equals `last batch` |
| restart | whether what follows is the whole actor, not a continuation |

`restart` is set when the device's cursor is greater than the actor's
version (the actor is not the one the device last spoke to).

### 4.3 The batch that was in flight

Before anything else the device settles its batch in flight, by comparing
its number with welcome's `last batch`:

- **equal**: the batch was applied and its answer was lost. The device
  handles the answer in welcome as in section 5.4, except that it leaves its
  cursor where it is. Catching up, which comes next, then brings anything
  newer; nothing of the batch is marked any more, so nothing newer is
  skipped.
- **greater**: the batch was not applied. It stays in flight, and the device
  sends the same message again once it has caught up.
- **less**: the device's database is older than what the actor has seen (it
  was restored from a copy). The device turns the batch back into waiting
  marks and counts on from `last batch`.

### 4.4 Catching up

After welcome the actor sends, as one or more **changes** messages (section
6), everything between the device's cursor and welcome's `version`. All of it
comes from one reading of the actor, taken before the actor reads the
device's next message, and the last message is marked `caught up`. Changes
the actor applies afterwards are sent afterwards.

- Continuing from cursor *c*:
  - for every row inserted after *c*, an *insert*;
  - for every other row with a column whose version is greater than *c*, an
    *update* with those columns and their current values;
  - for every deleted key whose version is greater than *c*, a *delete*.
- Restarting: an *insert* for every row, and no deletes.

A device does not push until it has caught up.

A device that has restarted and caught up removes every row of this actor
that it did not just receive and has no mark for.

## 5. Sending changes

### 5.1 push

Once caught up and with no batch in flight, the device turns its waiting
marks into a batch. In one transaction it takes the next batch number, reads
the current values of the marked rows and columns from the app's tables,
writes down the push message and removes the waiting marks. Then it sends
the message:

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| changes | the row changes, in the order the app first touched the rows |

The message is never rebuilt. Sent again, it is the same bytes.

If the app changes something the batch names while it is in flight, that is
a new waiting mark and goes out with the next batch.

### 5.2 What the actor does with a batch

Let *n* be the last batch applied from this client.

- batch = *n*: send the kept answer again; apply nothing.
- batch > *n*: apply it, as below.
- batch < *n*: the device is out of step. Close the socket.

The batch is applied in one transaction with the app's tables, and the
app's checks run inside it. Each row change is judged on its own; one being
rejected does not undo the others.

For an *insert*:

1. If the key is among the deleted keys, the result is *gone*.
2. If there is already such a row, the change is treated as an *update* of
   its columns (two devices made the same row; the later one's values stay).
3. If the table or a column is not one the actor knows, the result is
   *rejected*.
4. The app's check for the table is called with the identity and the change.
   It accepts, rejects with a reason, or accepts with some values corrected.
5. The row is inserted. Columns the change does not carry take the table's
   defaults. If the table's constraints refuse it, the result is *rejected*.
6. The actor's version goes up by one; the row and every column take it.

For an *update*:

1. If there is no such row, the result is *gone*, whether or not the key is
   among the deleted keys. An update never makes a row.
2. Unknown table or column: *rejected*.
3. The app's check is called with the identity, the change and the row as it
   is now.
4. The named columns are written. If the table's constraints refuse it, the
   result is *rejected*.
5. The actor's version goes up by one and the named columns take it.

For a *delete*:

1. If there is no such row, nothing changes and the result is *applied*.
2. The app's check is called as for an update.
3. The row and its versions are removed. The actor's version goes up by one
   and the key is recorded as deleted at it.

### 5.3 answer

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| version | the actor's version after the batch |
| results | one per row change, in the order of the push |

Each result says:

- **applied**, **rejected** (with a short reason) or **gone**;
- the **settled values**: what the actor holds, when the change has been
  judged, for the columns the change named. For a rejected delete, every
  column of the row. For *gone* or a rejected insert, none.

The actor keeps this answer for the client until its next batch.

### 5.4 What the device does with an answer

It reads the results against the push message it wrote down. In one
transaction, with its triggers told to record nothing:

- *applied* or *rejected* update, *applied* insert: write each settled value,
  unless the row has a waiting mark that covers that column or deletes the
  row (the app has changed it again; that change goes out next);
- *gone*, or a rejected insert: delete the row and its waiting marks;
- rejected delete: put the row back from the settled values;
- remove the batch in flight;
- set the cursor to the answer's version, unless the answer came in welcome
  (section 4.3).

The cursor may move to the answer's version because the device was caught up
when it pushed and the actor sends everything on a socket in the order it
applied it: every change by others below that version reached the device
before the answer did.

Rejections and *gone* are handed to the app, which may tell the person.

## 6. Receiving changes

### 6.1 changes

Sent while catching up, and afterwards whenever the actor applies a change
that did not come from this socket.

| Field | Meaning |
| --- | --- |
| changes | row changes with the values the actor holds |
| version | the actor's version once these are applied |
| caught up | set on the last message of catching up |

The sender of a batch does not receive its own changes this way; its answer
carries them.

### 6.2 What the device does with it

In one transaction, with its triggers told to record nothing:

- *insert* or *update*: write each column, skipping
  - any column the device's table does not have,
  - any column marked (waiting or in flight),
  - the whole change, if the row is marked as inserted or deleted.

  Columns of the device's table that are not synced are left as they are.
- an *update* for a row the device does not have and has no mark for: the
  device is out of step. It sets this actor's cursor to 0 and reconnects.
- *delete*: delete the row and its waiting marks. If the batch in flight
  names the row, its answer will say *gone*.
- when the message is marked `caught up`, or when the device was already
  caught up: set the cursor to the message's version.

Skipping a marked column loses nothing: every mark ends in an answer, and an
answer carries what the actor holds for that column once the device's own
change has been judged.

## 7. Being turned away

An actor may close a socket at any time because the identity may no longer
connect. The close carries that reason. The device stops syncing that actor
and tells the app; it does not reconnect on its own. What the device already
holds stays on the device.

## 8. Staying connected

The device sends the text frame `ping` every 30 seconds and expects the text
frame `pong`. A host answers it without waking the actor where it can. A
device that hears nothing for two intervals reconnects, and waits longer
between attempts each time, up to a limit.

Every other frame is binary: a protobuf message.

## 9. Versions

- **Protocol.** The number in hello. A change that an older peer could
  misread raises it. An actor may speak several.
- **Schema.** The app's number. A device never sends a column its tables do
  not have, and drops a column it receives and does not know. When the app
  raises its schema number, the device sets every cursor to 0, so that
  dropped columns arrive. An actor lists the oldest schema number it takes.

A server is deployed before the apps that need it, so an actor never meets a
table or column it does not know from an honest device; it rejects them.

## 10. Left room for

Not in version 1; the message layouts keep space for them.

- A row change kind that carries a delta to apply, not a value to set
  (adding to a number; an update to a document merged by the app's
  function).
- Messages an actor passes to the other sockets without keeping.
- Forgetting deleted keys. It needs, decided together: how old a cursor may
  be, what a device with an older one does, and what happens to its waiting
  marks for rows that were deleted and forgotten.

## 11. What the vectors must cover

A vector gives a starting state, what happens (edits, messages in a given
order, a crash, a reconnect) and the state every party must end in.

When two changes meet:

- two devices change the same column;
- two devices change different columns of one row;
- an edit made offline long ago arrives after a newer one;
- a column is edited again while its batch is in flight;
- a lost answer and a newer change by another device (section 4.3);
- a change skipped because of a mark is not lost in the end.

Arriving once:

- a batch sent twice is applied once;
- the app stops just after sending a batch;
- the actor applies a batch and the socket closes before the answer;
- the device stops between applying changes and moving its cursor;
- marks, batches and cursors of two actors do not mix.

Deleting and starting over:

- a device offline updates a row that was deleted meanwhile;
- an update and a delete of one row, in both orders;
- a change is applied while a device restarts;
- a restart keeps the device's unsynced columns and its marked rows;
- a row the device lacks arrives while continuing;
- a cursor ahead of the actor; a client id the actor has not seen;
- a database restored from a copy (batch number behind the actor's).

Rules, shapes and the app:

- a change rejected, and a change corrected, by the app's check;
- an identity turned away while connected;
- devices of an old and a new schema number in one actor;
- the largest and smallest integers, blobs and nulls arrive unchanged;
- a change applied from the actor is not recorded as the app's;
- a write from another connection or process is sent.

## 12. Open

- Whether every 64-bit integer survives the server. JavaScript's ordinary
  number cannot hold them all; either the server core is shown to carry them
  whole, or version 1 takes only integers a JavaScript number holds exactly.
  To be settled by trying it on a Durable Object.
- Keys of more than one column.
- Whether a batch can ask to be applied all or nothing.
- The largest message, and what a device does with a row that does not fit.
- What a device should do when its cursor is ahead of the actor. This draft
  restarts, which removes the device's rows the actor no longer has.
- Two databases with one client id (a copy restored on a second machine).
