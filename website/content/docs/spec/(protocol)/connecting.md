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
| definition | the digest of the device's manifest for this kind of actor ([Definition](/docs/spec/definition)) |
| client | the client id |
| actor | the actor id the device holds, if it holds one |
| cursor | the device's cursor for this actor, if it has one |
| synced_identity | the device's *synced identity*, if it has a cursor |

## welcome or refuse

The actor answers with one of:

- **refuse**, and closes. The reason is one of: the protocol version is not
  one it speaks; the definition is not the actor's own nor one it takes (the
  app must be updated).
- **welcome**:

| Field | Meaning |
| --- | --- |
| actor | the actor's id |
| identity | a value that names the socket's identity: the same for every socket of one identity, and for no two identities |
| version | the actor's version now: the mark up to which catch-up reaches |
| full_resync | whether what follows is the whole actor, not a continuation |

When a client says hello, the actor closes every earlier socket of that
client and applies no push read from one.

`full_resync` is set when:

- hello carries no cursor (a new device, or one that was being resynced);
- hello names an actor id that is not this actor's (the actor is not the
  one the device last spoke to, whatever its version);
- the device's cursor is greater than the actor's version;
- hello's `synced_identity` is not the socket's identity: what the device holds
  was sent to someone else, and rows may have excluded one of the
  two;
- the device's cursor is before *change log start* (the actor no longer keeps
  what the device missed);
- the actor chooses to: the change log after the cursor is more than it
  will send.

A device that is welcomed with `full_resync` gives up its cursor in the same
transaction in which it acts on the welcome, and has one again when it has
caught up. So a full resync that is cut short is begun again. The device keeps
its rows meanwhile.

If the actor's id is not the one the device holds, or the device's cursor
is greater than the actor's version, the device also gives up what it
knew of this actor's versions: *seen-through version*, and in its outbox the base version of
every update and the *seen-through version* of every insert, become 0. They were
another actor's. An edit then meets its column's rule as one made on
nothing, unless the column was last written on this actor by the device's
own last batch ([When a batch is confirmed](/docs/spec/sending#when-a-batch-is-confirmed)).

## Catch-up

After welcome the actor sends, as one or more **changes** messages
([Receiving changes](/docs/spec/receiving)), everything between the
device's cursor and welcome's `version`. All of it comes from one reading
of the actor, taken before the actor reads the device's next message, and
the last message is marked `caught up`. Changes the actor applies
afterwards are sent afterwards.

The last message always says the last batch applied from this client
([The in-flight batch](#the-in-flight-batch)).

**Continuing**, the actor sends the entries of its change log after the
cursor, oldest first, each as the message it was, less what excludes
the socket's identity. The device takes them as it takes changes that
arrive live. An entry made by a batch of this client's says so, as it did
when it was first sent.

**In a full resync**, the actor sends its state as *inserts*, in messages that
carry no `after`:

- every row of every table that is neither paged nor partitioned and whose
  rows follow no parent, less what excludes the socket's identity;
- after each row, every row that follows it;
- nothing of a table that is paged or partitioned: a device asks for what it
  wants of those ([Taking up a partition](/docs/spec/receiving#taking-up-a-partition)).

A device writes what a full resync sends over its confirmed rows. When it has
written the last message it removes, in that transaction, every confirmed
row it did not just receive and every held range; it sets *synced identity* to
welcome's identity, and its cursor to the message's version. It keeps its
outbox and its wanted partitions, none of which it now holds.

A device does not push, and does not ask for a page, until it has caught
up.

## The in-flight batch

A device never asks whether a batch arrived. Every changes message that
names a batch of the device's says the number of the last batch the actor
has applied from this client, as of that message
([changes](/docs/spec/receiving#changes)): the message that carries the
batch's own changes, and the last message of catch-up. On reading one,
in the transaction that writes its changes, the device:

- removes from its outbox every operation whose seq is that number or less;
- has no in-flight batch any more, if the in-flight batch's number is that number or
  less;
- tells the app the outcome of each operation removed, where the message
  says ([Batch result](/docs/spec/sending#batch-result)),
  and otherwise that it was **removed**;
- raises the base version of what is left in the outbox
  ([When a batch is confirmed](/docs/spec/sending#when-a-batch-is-confirmed)).

A batch still in flight once the device has caught up was not applied, and
is sent again.

This one rule covers every case:

- **The message was lost** (the socket closed after the actor applied the
  batch). Catch-up brings the entry again, or the last message names
  the batch, or a full resync does. The values the batch wrote come by the
  same road.
- **The database was restored from a backup**, and the database it replaces
  went on sending. The number is greater than anything the copy sent. An
  operation of the copy at or below it was in a batch the actor has
  applied, and is removed; one above it was in none, and is sent for the
  first time. An operation has the same seq in the copy as in the
  database the copy was made from, and that database sent its operations
  in batches numbered by their last seq: so nothing is counted twice.
  What the removed operations did is in the actor, and reaches the device
  with the rest of it.
- **The actor is not the one the device last spoke to**. The number is
  smaller than the device's operations, or 0. Nothing is removed, and the
  in-flight batch is sent to it once.

The app is told **removed** of an operation only where the actor no
longer holds its change result: after a restore, for operations of
batches before the lost database's last; or once the actor has dropped
what it kept.

It rests on one thing: an operation recorded after the copy was restored
has a seq the lost database never gave ([Seq](/docs/spec/device-state#seq)). If the device's
clock stood behind the lost database's seqs when such an operation was
recorded, and the device had not yet connected, that operation can lie at
or below the number and is removed as if it had been applied. The app is
told of every operation removed this way.
