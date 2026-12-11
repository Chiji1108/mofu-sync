---
title: Connecting
---

The device opens a WebSocket to the actor. The app's own request (its URL,
its credentials) decides which actor and which identity; an actor that will
not have this identity refuses the request before any message is sent.

## hello

The device's first message.

| Field | Meaning |
| --- | --- |
| protocol | 1 |
| schema | the app's schema number for its synced tables |
| client | the client id |
| actor | the actor id the device holds, if it holds one |
| cursor | the device's cursor for this actor |
| answered | the device's *answered through* |
| in flight | the number of the batch in flight, or 0 |
| held | for each paged table, the device's held ranges |

## welcome or refuse

The actor answers with one of:

- **refuse**, and closes. The reason is one of: the protocol version is not
  one it speaks; the schema number is older than the oldest it takes (the
  app must be updated).
- **welcome**:

| Field | Meaning |
| --- | --- |
| actor | the actor's id |
| version | the actor's version now: the mark up to which catching up reaches |
| last batch | the number of the last batch applied from this client, 0 if none |
| answer | the kept answer, when hello's `in flight` is not 0 and equals `last batch` |
| restart | whether what follows is the whole actor, not a continuation |

`restart` is set when:

- hello names an actor id that is not this actor's (the actor is not the
  one the device last spoke to, whatever its version);
- the device's cursor is greater than the actor's version;
- the device's cursor is below the floor (the actor has forgotten deletes
  the device never received);
- hello's `in flight` is not 0, equals `last batch`, and the answer is no
  longer kept;
- `last batch` equals neither hello's `answered` nor its `in flight`: the
  device and the actor do not agree on what was sent.

## The in-flight batch

Before anything else the device compares welcome's `last batch` with its
own two numbers:

- **equal to sent through**: the batch was applied and its answer was
  lost. The device handles the answer in welcome as in [What the device does with an answer](/docs/spec/sending#what-the-device-does-with-an-answer), except that it leaves its
  cursor where it is. Catching up, which comes next, then brings anything
  newer; nothing of the batch is waiting any more, so nothing newer is
  skipped. If welcome carries no answer (the actor has dropped it, and
  `restart` is set), the device removes the batch's operations, sets
  *answered through* to its number, and takes the whole actor, which holds
  what the batch did.
- **equal to answered through**: the two agree. A batch in flight was not
  applied. It stays in flight, and the device sends it again once it has
  caught up.
- **neither**: the two do not agree on what was sent, and `restart` is
  set. Either the device's database was put back from a copy, and the
  database it replaces went on sending (`last batch` is the greater), or
  the actor is not the one the device last spoke to (`last batch` is the
  smaller). The device:
  - removes every operation whose seq is `last batch` or less, and tells
    the app which they were;
  - has no batch in flight any more; the operations that remain are
    unsent;
  - sets *answered through* to `last batch`, and gives no later operation
    a seq at or below it;
  - takes the whole actor.

Why the third case counts nothing twice. An operation has the same seq in
the copy as in the database the copy was made from, and that database sent
its operations in batches numbered by their last seq. So an operation of
the copy at or below `last batch` was in a batch the actor has applied,
and one above it was in none. The first are removed and not sent again;
the second are sent for the first time. What the removed operations did is
in the actor, and reaches the device with the rest of it.

It rests on one thing: an operation recorded after the copy was put back
has a seq the lost database never gave ([Seq](/docs/spec/device-state#seq)). If the device's
clock stood behind the lost database's seqs when such an operation was
recorded, and the device had not yet connected, that operation can lie at
or below `last batch` and is removed as if it had been applied. The app is
told of every operation removed this way.

## Catching up

After welcome the actor sends, as one or more **changes** messages ([Receiving changes](/docs/spec/receiving)), everything between the device's cursor and welcome's `version`. All of it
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
that it did not just receive and that is not waiting, and every held range but
the new heads.

A row of a paged table kept this way, for its operations, may now lie outside
every held range, where nothing would keep it current. Before it pushes,
the device asks for those rows by their keys ([Asking for a page](/docs/spec/receiving#asking-for-a-page)).
Each comes back whole, with a range of its own, or is reported gone, and
then the device deletes it and its operations.

A device given a new head for a table ends its old head at its old cursor,
which leaves a gap between the two. It fills the gap by asking, when the
app wants those rows ([Asking for a page](/docs/spec/receiving#asking-for-a-page)).
