# Mofu Sync: protocol

Status: draft of protocol version 1. Nothing is implemented, and no vectors
exist yet. This document builds on two proposals of [DESIGN.md](DESIGN.md)
that have not been agreed: the device records which columns changed, not
their values (6.1), and the server keeps state, not a log (7). If either
changes, so does this.

It describes what a device and a space say to each other and what each must
do on hearing it. How a device finds a space, and how the space learns who
is calling, belong to the app.

## 1. Terms

- **Space**: one actor on the server and the tables in it.
- **Device**: one SQLite database of the app, on one machine. It has a
  **client id**, 16 random bytes made when Mofu's tables are first created
  and never changed.
- **Value**: what SQLite stores: null, a 64-bit integer, a 64-bit float, text
  (UTF-8) or a blob.
- **Row change**: a table's name, a row's key, and either *set* with some of
  the row's columns and their values, or *delete*.
- **Key**: the value of the table's primary key. **Proposal:** version 1
  takes single-column keys only.

## 2. What the space keeps

Beside the app's tables, in the same database:

- **version**: a counter, 0 in a new space. Every row change the space
  applies takes the next number.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **deleted keys**: for each deleted row, its table, key and the version of
  the delete.
- **horizon**: deleted keys with a version at or below it have been
  forgotten. 0 until the space first forgets any.
- **clients**: for each client id, the number of the last batch applied from
  it and the answer that was sent.

## 3. What the device keeps

In the app's database, for each space it syncs:

- **cursor**: the version up to which it has everything. 0 at first.
- **marks**: which columns of which rows the app has changed, and which rows
  it has deleted, that the space has not yet answered. Each mark is either
  waiting or in flight with a batch number.
- **batch number**: counted up from 1 per space. At most one batch is in
  flight per space.

## 4. Connecting

The device opens a WebSocket to the space. The app's own request (its URL,
its credentials) decides which space and which identity; a space that will
not have this identity refuses the request before any message is sent.

### 4.1 hello

The device's first message.

| Field | Meaning |
| --- | --- |
| protocol | 1 |
| schema | the app's schema number for its synced tables |
| client | the client id |
| cursor | the device's cursor for this space |

### 4.2 welcome or refuse

The space answers with one of:

- **refuse**, and closes. The reason is one of: the protocol version is not
  one it speaks; the schema number is older than the oldest it takes (the
  app must be updated).
- **welcome**:

| Field | Meaning |
| --- | --- |
| version | the space's version now |
| last batch | the number of the last batch applied from this client, 0 if none |
| restart | whether what follows is the whole space, not a continuation |

`restart` is set when the device's cursor is greater than the space's
version, or less than its horizon. Otherwise what follows continues from the
cursor.

### 4.3 Catching up

After welcome the space sends, as one or more **changes** messages (section
6), everything the device lacks, and marks the last of them `caught up`. It
sends all of it before it reads the device's next message.

- Continuing from cursor *c*: for every row with a column whose version is
  greater than *c*, a *set* with those columns and their current values; for
  every deleted key whose version is greater than *c*, a *delete*.
- Restarting: a *set* with every column for every row. No deletes.

A device that has restarted and caught up removes every row of this space
that it did not just receive and has no mark for, then sets its cursor.

## 5. Sending changes

### 5.1 push

The device turns its waiting marks into a batch: it gives them the next
batch number, reads the current values of the marked columns from the app's
tables, and sends:

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| changes | the row changes, in the order the app made them |

A row the app inserted is a *set* with all its columns. A row it deleted is
a *delete*, and replaces any marks for its columns.

If the app changes a marked column again while its batch is in flight, that
is a new waiting mark, sent with the next batch.

### 5.2 What the space does with a batch

Let *n* be the last batch applied from this client.

- batch = *n*: the answer was lost. Send the kept answer again; apply
  nothing.
- batch > *n*: apply it, as below.
- batch < *n*: the device is out of step. Close the socket.

The batch is applied in one transaction with the app's tables. Each row
change is judged on its own; one being rejected does not undo the others.

For a *set*:

1. If the key is among the deleted keys, the result is *gone*.
2. If the table or a column is not one the space knows, the result is
   *rejected*.
3. The app's check for the table is called with the identity, the change and
   the row as it is now (or nothing, if there is no such row). It accepts,
   rejects with a reason, or accepts with some values corrected.
4. An accepted change is written: an insert if there is no such row, else an
   update of the named columns. If the table's own constraints refuse it,
   the result is *rejected*.
5. The space's version goes up by one and the named columns take it.

For a *delete*:

1. If the key is already deleted, nothing changes and the result is applied.
2. The app's check is called as above.
3. An accepted delete removes the row and its column versions. The space's
   version goes up by one and the key is recorded as deleted at it.

### 5.3 answer

| Field | Meaning |
| --- | --- |
| batch | the batch number |
| version | the space's version after the batch |
| results | one per row change, in order |

Each result says:

- **applied**, **rejected** (with the app's reason, a short string) or
  **gone**;
- the **settled values**: what the space now holds for the columns the
  change named. For a rejected delete, every column of the row. For *gone*,
  or a rejected insert, none.

The space keeps this answer for the client until its next batch.

### 5.4 What the device does with an answer

In one transaction, with its triggers told to record nothing:

- for each result, write each settled value into the app's table, unless a
  waiting mark exists for that column (the app has changed it again);
- for *gone* or a rejected insert, delete the row;
- for a rejected delete, put the row back;
- remove the batch's marks;
- set the cursor to the answer's version.

The cursor may jump to the answer's version because the space sends
everything in the order it applied it: every change by others below that
version reached this socket before the answer did.

Rejections are handed to the app, which may tell the person.

### 5.5 After a lost connection

A batch in flight when the socket closed is sent again, with the same number
and the values the columns hold now, once the device has reconnected and
caught up. If the first attempt was applied, the kept answer comes back and
the values that were actually applied return to the device as settled
values; any later edit is a waiting mark and goes out next.

If welcome's `last batch` is greater than the device's own batch number (the
device's database was restored from a copy), the device continues counting
from `last batch`.

## 6. Receiving changes

### 6.1 changes

Sent while catching up, and afterwards whenever the space applies a batch
from another socket.

| Field | Meaning |
| --- | --- |
| changes | row changes with their settled values |
| version | the space's version once these are applied |
| caught up | set on the last message of catching up |

The sender of a batch does not receive its own changes this way; its answer
carries them.

### 6.2 What the device does with it

In one transaction, with its triggers told to record nothing:

- for a *set*: write each column, skipping any column the device has a mark
  for and any column its table does not have. If the device has a mark that
  deletes the row, skip the whole change. If the device has no such row, no
  mark for it, and the change does not carry every column the device's table
  requires, the device is out of step: it sets this space's cursor to 0 and
  reconnects.
- for a *delete*: delete the row and drop any marks for it.
- set the cursor to the message's version (once `caught up`, or at once when
  not catching up).

## 7. Staying connected

**Proposal.** The device sends the text frame `ping` every 30 seconds and
expects the text frame `pong`. A host answers it without waking the actor
where it can. A device that hears nothing for two intervals reconnects, and
waits longer between attempts each time, up to a limit.

Every other frame is binary.

## 8. Versions

- **Protocol.** The number in hello. A change that an older peer could
  misread raises it. A space may speak several.
- **Schema.** The app's number. A device never sends a column its tables do
  not have, and drops a column it receives and does not know. When the app
  raises its schema number, the device sets every cursor to 0, so that
  dropped columns arrive. A space lists the oldest schema number it takes.

A server is deployed before the apps that need it, so a space never meets a
table or column it does not know from an honest device; it rejects them
(5.2).

## 9. Left room for

Not in version 1; the message layouts keep space for them.

- A row change kind that carries a delta to apply, not a value to set
  (adding to a number; an update to a document merged by the app's
  function).
- Messages a space passes to the other sockets without keeping.

## 10. Open

- The encoding. DESIGN.md proposes protobuf.
- The form of the vectors: most likely a starting state for a space, the
  messages that arrive, and the messages and tables expected afterwards.
- Keys of more than one column.
- Whether a batch can ask to be applied all or nothing.
- The largest message, and what a device does with a row that does not fit.
- When and how a space moves its horizon.
- Whether changes made on the server by the app's own code (not from a
  device) take versions the same way.
