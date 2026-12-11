# Mofu Sync: protocol

Status: draft of protocol version 1. Nothing is implemented, and no vectors
exist yet. Section 11 lists the cases the vectors must cover.

This document says what a device and an actor say to each other and what each
must do on hearing it. How a device finds an actor, and how the actor learns
who is calling, belong to the app. The reasons behind the rules are in
[DESIGN.md](DESIGN.md).

## At a glance

The sections below say exactly what each step is. These two pictures only
show where the steps sit.

The messages, in the order of one ordinary connection:

```mermaid
sequenceDiagram
    participant D as Device
    participant A as Actor
    participant O as Another device
    D->>A: hello (cursor, batch in flight)
    A->>D: welcome (version, last batch, kept answer)
    Note over D: settle the batch in flight (4.3)
    A->>D: changes, the last marked caught up
    Note over D: cursor = welcome's version
    D->>A: push (batch n)
    Note over A: apply once, in one transaction
    A->>D: answer (batch n, results, settled values)
    Note over D: cursor = the answer's version
    A->>O: changes
    O->>A: push
    A->>O: answer
    A->>D: changes
```

The states a device passes through for one actor. Changes from the actor
may arrive in any state under Connected, and the app may write in any state
at all; a write only adds marks.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: open the socket, send hello
    Connecting --> Disconnected: refuse
    Connecting --> Connected: welcome
    state Connected {
        [*] --> Settling
        Settling --> CatchingUp: the batch in flight is settled (4.3)
        CatchingUp --> Idle: caught up, nothing to send
        CatchingUp --> InFlight: caught up, a batch or marks to send
        Idle --> InFlight: the app writes, push
        InFlight --> Idle: answer, no marks waiting
        InFlight --> InFlight: answer, push the next batch
    }
    Connected --> Disconnected: the socket is lost
    Connected --> TurnedAway: closed, the identity may not connect
    TurnedAway --> [*]
```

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
- **Column kind**: a synced column is a **value** column, which is set, or
  a **counter**, an integer which is added to. Device and actor agree on the
  kind of every column.
- **Row change**: a table's name, a row's key, and one of
  - **insert**, with every synced column of the row and its value;
  - **update**, with some of the row's columns. A value column comes with
    its value and a **base**; a counter comes with an **amount** to add;
  - **delete**.
- **Table mode**: a synced table is **full**, held whole by every device,
  or **paged**, of which a device holds the newest rows and whatever older
  ones it has asked for. Device and actor agree on the mode of every table.
- **Arrival**: the version at which the actor inserted a row. Rows of a
  table are paged in the order of their arrival, so a new row always comes
  after every row there is.
- **Range**: the arrivals after one version and up to another, written
  (*after*, *through*].
- **Base**: the version of a column's value that an edit was made on: the
  version the device holds for that column when it sends (section 3).

Everything a device keeps is kept per actor. A row is named by its actor, its
table and its key; marks, batches and cursors of different actors never mix.

## 2. What the actor keeps

Beside the app's tables, in the same database:

- **version**: a counter, 0 in a new actor. Every row change the actor
  applies takes the next number.
- **row versions**: for each row, the version at which it was inserted.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **deleted keys**: for each deleted row, its table, key, the version of the
  delete and when it was made, until the actor forgets it (section 2.1).
- **floor**: the version of the newest delete the actor has forgotten. 0
  while it has forgotten none.
- **clients**: for each client id, the number of the last batch applied from
  it, the answer that was sent, the cursor it gave in its last hello and
  when that was.

### 2.1 Forgetting deleted keys

The app sets a period, or says never. The actor forgets deleted keys oldest
first, and may forget one only when both hold:

- the delete is older than the period;
- every client that has said hello within the period gave a cursor at or
  above the delete's version.

The first keeps a promise to the app (below). The second only spares
devices a restart: a device whose cursor is below the floor is sent the
whole actor again (section 4.2), so every device ends in the same state
wherever the floor is.

What forgetting changes:

- An *insert* whose key was deleted and forgotten makes the row anew. The
  actor cannot tell it from the first insert of a row it never had. So the
  promise is: **an insert younger than the period never brings back a
  deleted row; an older one may.** It can be older only if it was never
  sent (a device offline for longer than the period) or if the database was
  restored from a copy made before the period.
- An *update* or *delete* of a forgotten row is answered as for any missing
  row (section 5.2). Forgetting does not change it.

After the same period the actor may drop the answer it kept for a client.
It never drops the client's last batch number: that number is what stops a
batch from being applied twice, however late it is sent again.

## 3. What the device keeps

In the app's database, for each actor it syncs:

- **cursor**: the version up to which it has everything. 0 at first.
- **column versions**: for each value column of each row, the version the
  actor gave with the value the device last wrote there. None for a row the
  device made and has not had answered.
- **waiting marks**: what the app has changed and Mofu has not yet sent. A
  mark names a row and says one of: the row was inserted; these columns were
  updated; the row was deleted. A mark holds no values. With each updated
  counter it holds the amount added so far.
- **the batch in flight**, if there is one: its number, and the exact push
  message that was sent, values included. At most one batch is in flight per
  actor. The rows and columns it names count as marked until it is answered.
- **batch number**: counted up from 1 per actor.
- **held ranges**, for each paged table: the ranges within which the device
  has every row the actor has. Once the device has caught up, the newest of
  them reaches its cursor and grows with it: that one is the **head**.

A column is *marked* while a waiting mark or the batch in flight names it.
While a value column is marked, the device does not write what it receives
for it (section 6.2), neither the value nor the version. So the version it
holds for a marked column is the version of the value the app's edit was
made on.

How the waiting marks combine:

- amounts added to a counter add up;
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
| held | for each paged table, the device's held ranges |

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

`restart` is set when:

- the device's cursor is greater than the actor's version (the actor is not
  the one the device last spoke to);
- the device's cursor is below the floor (the actor has forgotten deletes
  the device never received);
- hello's `in flight` equals `last batch` and the answer is no longer kept.

### 4.3 The batch that was in flight

Before anything else the device settles its batch in flight, by comparing
its number with welcome's `last batch`:

- **equal**: the batch was applied and its answer was lost. The device
  handles the answer in welcome as in section 5.4, except that it leaves its
  cursor where it is. Catching up, which comes next, then brings anything
  newer; nothing of the batch is marked any more, so nothing newer is
  skipped. If welcome carries no answer (the actor has dropped it, and
  `restart` is set), the device removes the batch in flight and takes the
  whole actor, which holds what the batch did.
- **greater**: the batch was not applied. It stays in flight, and the device
  sends the same message again once it has caught up.
- **less**: the device's database is older than what the actor has seen (it
  was restored from a copy). The device turns the batch back into waiting
  marks, with the amounts the message carried, and counts on from
  `last batch`.

### 4.4 Catching up

After welcome the actor sends, as one or more **changes** messages (section
6), everything between the device's cursor and welcome's `version`. All of it
comes from one reading of the actor, taken before the actor reads the
device's next message, and the last message is marked `caught up`. Changes
the actor applies afterwards are sent afterwards.

For a full table:

- Continuing from cursor *c*:
  - for every row inserted after *c*, an *insert*;
  - for every other row with a column whose version is greater than *c*, an
    *update* with those columns and their current values;
  - for every deleted key whose version is greater than *c*, a *delete*.
- Restarting: an *insert* for every row, and no deletes.

For a paged table:

- Continuing from cursor *c*:
  - an *insert* for each of the newest rows that arrived after *c*, a page
    of them at most (the actor's page size);
  - for every row within the ranges hello named, with a column whose
    version is greater than *c*, an *update* with those columns;
  - for every deleted key of the table whose version is greater than *c*,
    a *delete*.
- Restarting: an *insert* for each of the newest rows, a page at most.

Where more rows arrived than a page holds, or the device is restarting, the
last message names the table's new **head**: the arrival after which the
device now has every row. Where all of them fitted, no head is named and
the device's head simply goes on.

A device does not push until it has caught up.

A device that has restarted and caught up removes every row of this actor
that it did not just receive and has no mark for, and every held range but
the new heads.

A device given a new head for a table ends its old head at its old cursor,
which leaves a gap between the two. It fills the gap by asking, when the
app wants those rows (section 6.3).

## 5. Sending changes

### 5.1 push

Once caught up and with no batch in flight, the device turns its waiting
marks into a batch. In one transaction it takes the next batch number, reads
the current values of the marked rows and value columns from the app's
tables, takes each value column's base from the column versions (0 where
there is none) and the counters' amounts from the marks, writes down the
push message and removes the waiting marks. Then it sends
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

1. If the key is among the deleted keys, the result is *gone*. A key the
   actor has forgotten (section 2.1) is not among them.
2. If there is already such a row, two devices made the same row. The
   change is treated as an *update* of its columns: each value column with
   base 0, each counter's value as an amount.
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
2. Unknown table or column, a value sent for a counter, or an amount sent
   for a value column: *rejected*.
3. Each value column whose version on the actor is greater than its base is
   in **conflict**: it was changed after what the device had seen. The
   column's rule decides:
   - *last*: the arriving value stands;
   - *reject*: the column is taken out of the change;
   - a function: the arriving value is replaced by what the app's function
     returns, given the value held and the value arriving.

   A value column not in conflict stands as sent. Counters are never in
   conflict.
4. If no column is left, nothing changes and the result is *applied*.
5. The app's check is called with the identity, the change as it now
   stands, and the row as it is now.
6. The value columns are written and the amounts are added. If the table's
   constraints refuse it, or a sum does not fit a 64-bit integer, the result
   is *rejected*.
7. The actor's version goes up by one and the written columns take it.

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
  judged, for the columns the change named, each value column with its
  version. For a rejected delete, every
  column of the row. For *gone* or a rejected insert, none;
- the **conflicts**: the value columns found in conflict (section 5.2),
  whatever their rule then did.

The actor keeps this answer for the client until its next batch.

### 5.4 What the device does with an answer

It reads the results against the push message it wrote down. In one
transaction, with its triggers told to record nothing:

- *applied* or *rejected* update, *applied* insert:
  - for a value column with no waiting mark, write the settled value and
    its version;
  - for a value column the row has a waiting mark for (the app has changed
    it again; that change goes out next), leave the value. If the change
    was *applied* and the column is not among the conflicts, take the
    settled version; otherwise leave the version too;
  - for a counter, write the settled value plus the waiting amount, if
    there is one;
- a waiting mark that deletes the row: write nothing;
- *gone*, or a rejected insert: delete the row and its waiting marks;
- rejected delete: put the row back from the settled values;
- remove the batch in flight;
- set the cursor to the answer's version, unless the answer came in welcome
  (section 4.3).

The cursor may move to the answer's version because the device was caught up
when it pushed and the actor sends everything on a socket in the order it
applied it: every change by others below that version reached the device
before the answer did.

Why a marked column takes the version in one case only. The waiting edit
was made on top of the value the batch carried. If the actor took that
value as sent, the edit rests on what the actor now holds, so the column's
version becomes that one. If the column was in conflict, the actor holds
something the device has not seen (the other device's value, or a merge).
The version stays, and the next push meets the rule again: under *reject*
an edit made on top of a refused edit is refused too, and under a function
the merge is made again and loses nothing.

Rejections, *gone* and conflicts are handed to the app with the settled
values. The app may tell the person, or fold a merged value into what it
has open.

## 6. Receiving changes

### 6.1 changes

Sent while catching up, and afterwards whenever the actor applies a change
that did not come from this socket.

| Field | Meaning |
| --- | --- |
| changes | row changes with the values the actor holds, each value column with its version |
| version | the actor's version once these are applied |
| caught up | set on the last message of catching up |
| heads | with `caught up`: the new head of each paged table that has one (section 4.4) |

The sender of a batch does not receive its own changes this way; its answer
carries them.

### 6.2 What the device does with it

In one transaction, with its triggers told to record nothing:

- *insert* or *update*: write each column, and each value column's
  version with it, skipping
  - any column the device's table does not have,
  - any value column that is marked,
  - the whole change, if the row is marked as inserted or deleted.

  A counter is written as the received value, plus the amount the batch in
  flight carries for it, plus the waiting amount.

  Columns of the device's table that are not synced are left as they are.
- an *update* for a row the device does not have and has no mark for:
  - in a full table, the device is out of step. It sets this actor's cursor
    to 0 and reconnects;
  - in a paged table, the row is one the device does not hold. Nothing is
    done.
- *delete*: delete the row and its waiting marks. If the batch in flight
  names the row, its answer will say *gone*. A delete of a row the device
  does not have does nothing.
- when the message is marked `caught up`, or when the device was already
  caught up: set the cursor to the message's version.

Skipping a marked column loses nothing: every mark ends in an answer, and an
answer carries what the actor holds for that column once the device's own
change has been judged.

Adding the amount in flight counts nothing twice. The actor sends on a
socket in the order it applied, so a value received before the batch's
answer was read before the batch was applied. After the answer nothing is
in flight. On reconnecting, the batch is settled before anything is
received (section 4.3).

### 6.3 Asking for a page

A device that has caught up may ask for rows of a paged table it does not
hold.

**page request**:

| Field | Meaning |
| --- | --- |
| request | a number the device chooses, to match the answer |
| table | the paged table |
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
| rows | *inserts*, with the values the actor holds and their versions |
| ranges | the ranges these rows are all of: one, or for *keys* one for each row, holding that row alone |
| gone | the keys asked for that the actor has no row for |

The range reaches as far as the actor looked: down to 0 when no older row
is left, up to the actor's version when no newer one is.

The device writes the rows as section 6.2 says, in one transaction with
adding the ranges to its held ranges; ranges that touch or overlap become
one. A page is sent in its place among the actor's other messages, so it
holds what the actor held when it was sent, and every later change comes
after it.

A request not answered when the socket closes is asked again by the device
if it still wants the rows.

A device may let go of a held range that is not the head at any time: with
its triggers told to record nothing, it deletes the rows in it that have no
mark, and the range. Nothing is said to the actor.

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

- Further kinds of column change beside a value to set and an amount to
  add, such as the changed part of a document.
- Messages an actor passes to the other sockets without keeping.
- A lighter restart: the device names the keys it holds and the actor says
  which are gone, in place of sending every row.

## 11. What the vectors must cover

A vector gives a starting state, what happens (edits, messages in a given
order, a crash, a reconnect) and the state every party must end in.

When two changes meet:

- two devices change the same column;
- two devices change different columns of one row;
- an edit made offline long ago arrives after a newer one;
- a column is edited again while its batch is in flight;
- a column is edited while the device is catching up, both after its new
  value has arrived and before;
- a lost answer and a newer change by another device (section 4.3);
- a change skipped because of a mark is not lost in the end.

Rules for columns:

- under each rule, an edit that is in conflict and one that is not;
- under *reject*, an edit made on top of a refused edit is refused too;
- under a function, a second edit made while the first is in flight is
  merged again, and nothing of the other device's is lost;
- a value corrected by the app's check is not a conflict for the next edit
  of the same device;
- an edit rejected by the app's check, then made again, is not in conflict;
- an insert that meets an existing row, under each rule;
- the conflicts reach the app.

Counters:

- two devices add to one counter;
- a value arrives before, and after, the answer to a batch that adds;
- an addition whose answer is lost; an addition that is rejected;
- the app adds again while an addition is in flight;
- the actor sets a counter while a device has additions unanswered;
- an insert that meets an existing row adds its counters;
- a value sent for a counter, and an amount sent for a value column;
- a sum that does not fit.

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

Paged tables:

- a device away while less than a page arrived: its head goes on;
- a device away while more than a page arrived: a new head and a gap;
- the gap filled from both ends until the ranges meet and become one;
- a row inside a held range is edited, and deleted, while the device is
  away; the same for a row outside every held range;
- an update arrives live for a row the device does not hold;
- a page arrives for rows of which the device has marked some;
- *around* a key in a gap, at either end of the table, and for no row;
- rows asked for by key far from any held range are kept current
  afterwards, across a reconnect too;
- a restart keeps only the newest page and the marked rows;
- the device's own insert is inside its head once answered;
- a range let go and asked for again.

Forgetting deletes:

- a delete is not forgotten before the period, nor while a client seen
  within the period has not received it;
- a device with a cursor below the floor restarts, and keeps its marked
  rows;
- that device's update to a row deleted and forgotten is answered *gone*;
- an insert of a forgotten key makes the row, and reaches every device;
- a lost answer that has been dropped: the device restarts and the batch is
  not applied twice, its additions to counters included.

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
- The largest page a device may ask for, and how many held ranges hello may
  carry before a device must let some go.
- Keys of more than one column.
- Whether a batch can ask to be applied all or nothing.
- The largest message, and what a device does with a row that does not fit.
- What a device should do when its cursor is ahead of the actor. This draft
  restarts, which removes the device's rows the actor no longer has.
- Two databases with one client id (a copy restored on a second machine).
