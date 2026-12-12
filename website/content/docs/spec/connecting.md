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
| cursor | the device's cursor for this actor, if it has one |
| answered | the device's *answered through* |
| in flight | the number of the batch in flight, or 0 |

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

When a client says hello, the actor closes every earlier socket of that
client and applies no push read from one. A batch sent on a socket the
device has given up is applied only when it is sent again.

`restart` is set when:

- hello carries no cursor (a new device, or one that was restarting);
- hello names an actor id that is not this actor's (the actor is not the
  one the device last spoke to, whatever its version);
- the device's cursor is greater than the actor's version;
- the client last said hello under another identity: what it holds was
  sent to someone else, and rows may have been kept from one of the two;
- the device's cursor is before *log start* (the actor no longer keeps
  what the device missed);
- the actor chooses to: the change log after the cursor is more than it
  will send;
- hello's `in flight` is not 0, equals `last batch`, and the answer is no
  longer kept;
- `last batch` equals neither hello's `answered` nor an `in flight` that
  is not 0: the device and the actor do not agree on what was sent.

A device that is welcomed with `restart` gives up its cursor in the same
transaction in which it acts on the welcome, and has one again when it has
caught up. So a restart that is cut short is begun again.

If the actor's id is not the one the device holds, or the device's cursor
is greater than the actor's version, the device also gives up every column
version it holds, and *seen through*, in its state and in every insert
in its log. They were another actor's. A waiting column then goes
out with base 0 and meets its rule.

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
the second are sent for the first time. One case apart: an operation on
a row whose insert was among the removed, where that insert had met a
row of another generation. The device never read the answer that said
so, and the operation is removed when the actor's row arrives
([What the device does with it](/docs/spec/receiving#what-the-device-does-with-it)).
The app is told. The same holds where a lost answer has been dropped. What the removed operations did is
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

**Continuing**, the actor sends the entries of its change log after the
cursor, oldest first, each as the message it was. The device takes them as
it takes changes that arrive live.

One thing is left out. Where more rows of one partition of a paged table
arrived after the cursor than a page holds (the actor's page size), the
actor sends the inserts of the newest page of them only, and the last
message names the partition's new **head**: the arrival after which a
device that holds the partition now has every row. Rows kept from the
socket's identity are not counted. The actor does this for every
partition, not knowing which the device holds; a device passes over a
head named for a partition it does not hold. Changes to the rows left out
may still be sent; the device passes over a change to a row it does not
have ([What the device does with it](/docs/spec/receiving#what-the-device-does-with-it)).

**Restarting**, the actor sends its state:

- for a full table that is not divided, an *insert* for every row;
- for a paged table that is not divided, an *insert* for each of the
  newest rows, a page at most, and the last message names its new head;
- for a divided table, nothing: the actor does not know which partitions
  the device holds;
- after each row, an *insert* for every row that goes with it.

Nothing kept from the socket's identity is sent
([Rows kept from an identity](/docs/spec/receiving#rows-kept-from-an-identity)).

A device does not push until it has caught up.

A device that has restarted and caught up removes every row of this actor
that it did not just receive and that is not waiting, and every held range but
the new heads. It keeps its wanted partitions, none of which it now
holds, and takes each up again
([Taking up a partition](/docs/spec/receiving#taking-up-a-partition)).

A row kept this way, for its operations, may now lie outside every held
range, where nothing would keep it current. Before it pushes, the device
asks by their keys for those of them whose insert is not in its log
([Asking for a page](/docs/spec/receiving#asking-for-a-page)). A row whose insert is still in the log is the
device's own, not yet sent.
Each comes back whole, with a range of its own and the rows that go with
it, or is reported gone, and then the device deletes it, the rows that go
with it, and their operations.

A row that goes with a parent the device no longer has is not asked for.
It is kept for its operations, and deleted once they are answered
([What the device does with an answer](/docs/spec/sending#what-the-device-does-with-an-answer)).

A device given a new head for a partition ends its old head at its old cursor,
which leaves a gap between the two. It fills the gap by asking, when the
app wants those rows ([Asking for a page](/docs/spec/receiving#asking-for-a-page)).
