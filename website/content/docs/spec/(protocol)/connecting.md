---
title: Connecting
---

The device starts an [HTTPS exchange](/docs/spec/http) or opens a WebSocket. The app's own request (its URL,
its credentials) decides which actor and which identity
([Access](/docs/spec/access)).

For WebSockets a browser with a token includes it among the subprotocols the socket
names, since a browser's socket carries no header of the page's: `mofu`,
and `mofu.token.` followed by the token, as UTF-8 in base64url with no
padding. The server takes `mofu`, and reads the token as it would one in an
`Authorization: Bearer` header. A client given none names no subprotocol.

## hello

The device's first message.

| Field | Meaning |
| --- | --- |
| contract | the digest of the device's manifest for this kind of actor: 8 bytes ([Definition](/docs/spec/definition)) |
| client | the client id |
| account | whose the database is ([Device state](/docs/spec/device-state)) |
| actor | the actor id the device holds, if it holds one |
| cursor | the device's cursor for this actor, if it has one |
| synced_identity | the device's *synced identity*, if it has a cursor |

## welcome, incompatible or refused

The actor answers with one of:

- **refused**, and closes: the identity may not connect, or is not the
  database's `account` ([Access](/docs/spec/access#refused)).
- **incompatible**, and closes: the device's contract is not the actor's
  own nor one it takes ([Contracts that differ](#contracts-that-differ)).
- **welcome**:

| Field | Meaning |
| --- | --- |
| actor | the actor's id |
| identity | a value that names the socket's identity, and its membership where the app gives one: the same for every socket of one identity in one membership, and for no two others ([Membership](/docs/spec/access#membership)) |
| version | the actor's version now: the mark up to which catch-up reaches |
| last_batch | the number of the last batch the actor has applied from this client; 0 if none |
| full_resync | whether what follows is the whole actor, not a continuation |

Once the account and access checks pass, a hello supersedes earlier sync connections of that client, even on contract mismatch. Refused attempts cannot evict a writer. Notification sockets have independent keys. Who was present on it is gone for the others.

`full_resync` is set when:

- hello carries no cursor (a new device, or one that was being resynced);
- hello names an actor id that is not this actor's (the actor is not the
  one the device last spoke to, whatever its version);
- hello's `synced_identity` is not welcome's `identity`: what the device holds
  was sent to someone else, or to the same person in a membership that ended, and rows may have excluded one of the
  two;
- the device's cursor is before *expired through* (the actor no longer knows
  of every delete the device missed, [Tombstone expiry](/docs/spec/actor-state#tombstone-expiry)).

A device that is welcomed with `full_resync` gives up its cursor in the same
transaction in which it acts on the welcome, and has one again when it has
caught up. So a full resync that is cut short is begun again. The device keeps
its rows meanwhile.

Before it does anything else with a welcome, the device compares
`last_batch` with its own *last batch*
([A database set back](#a-database-set-back)). If the actor's id is
not the one the device holds, the welcome is of a full resync, and the device is reset when that is
complete ([Reset](#reset)). Until then it holds the rows, the outbox and the actor id it held.

## Catch-up

After welcome the actor sends, in **changes** messages
([Receiving changes](/docs/spec/receiving)), what brings the device from
its cursor to where the actor is. It is one message, from one reading of the actor, or, where that would be too large,
several ([In parts](#in-parts)). The last of them is marked `caught up`. Changes the actor applies
afterwards are sent afterwards.

The last message always says the last batch applied from this client
([The in-flight batch](#the-in-flight-batch)).

**Continuing**, the actor sends what the rows have come to
since the cursor, not each change on the way. Its `after` is the device's
cursor and its `version` is welcome's. It is read from the actor's rows and tombstones alone: a row whose
*arrival version* is greater than the cursor is new, a column whose version is greater was written since, and a
tombstone whose version is greater is a delete.

A row is looked at by its lives. *Before* is the generation the
identity was sent as of the cursor, *now* the generation it may be sent at
the reading, and either may be none: no row was there, or the row
excluded the identity.

| Before | Now | Sent |
| --- | --- | --- |
| a generation | the same | an *update*: each column written since, with the value held and its version, and the generations of inserts coalesced into the row since |
| a generation | none | a *delete* of the one before |
| none | a generation | an *insert* of the row as it is |
| a generation | another | a *delete* of the one before, and an *insert* of the one now |
| none | none | nothing |

- A row deleted with its parent is told by the parent's *delete*.
- Whom a row excludes is of its life. A delete is left out or sent by
  whom the deleted row excluded, whatever the row now under its key says.
  One of a life that arrived after the cursor is not sent.
- A merging column is sent as the document the actor holds, as the payload
  to merge in, and not as the payloads that made it. A column
  restarted since carries its new generation, and is put in place of what
  was held.
- The device takes in the *deletes* first, then the *updates*, then the *inserts*, a row
  after the one it follows. A parent changed last comes after its child, and may come
  in a later part, so the order is made once all of them are there. Until then a device shows
  nothing of a part, and need not hold the parts in memory: one that keeps them in its database drops
  them where the connection ends before the last.

So what was written and then written over, or made and then deleted, while
a device was away is not sent to it. That is said of the reading: what was
sent before it, or is on its way, is not called back.

It is written in one transaction, as every changes message is,
so a socket that closes before it has arrived whole leaves the device's
rows and its cursor as they were.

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
welcome's identity, its actor id to welcome's, and its cursor to the message's version. If the actor is another than
the one it held, or the *synced identity* it had is not welcome's, it is reset in that same transaction ([Reset](#reset)). Otherwise it keeps its
outbox. It keeps its wanted partitions, none of which it now holds.

A device does not push, and does not ask for a page, until it has caught
up.

### In parts

What is too large for one message, in catch-up, in a full resync or of one transaction, is sent in parts. The actor reads a part, sends it
marked `more`, and reads the next only when the device says it has that one, with a **next** message, which has no fields. So the
actor holds one part however much there is, and does its other work in between.

- **The parts are of one moment**: the rows and the tombstones as they were at the actor's version when the first was read, the *end* of
  them all. What is written meanwhile is in none of them. How an actor still knows a row as it was is its own affair
  ([On the server](/docs/architecture/server#what-mofu-does-there)).
- They go **in the order of the versions that last wrote what they hold**. The `version` of a part is how far it has come, and the next is what
  lies after that. The last, the one with no `more`, has the end as its `version`.
- **The device keeps the parts aside**, and takes them in as one, in one transaction, with the last. Each generation of a row is spoken
  of once, so it has only to join them. Until the last its rows, its cursor and its outbox are as they were.
- **What has changed since the end is the next difference**: the actor sends it at once after the last part, its `after` the end of the one before, in one message or
  in parts of its own. Nothing else is sent on the socket in between but
  what the device asks for ([A page that comes between parts](/docs/spec/receiving#a-page-that-comes-between-parts)). So each difference has an end, however much is written
  meanwhile, and the device then shows what was so when it began.
- **`caught up` is on the last part of the first difference**, though the actor may be further by then. From there the device pushes, and stays caught up while the socket is open. The flag is also on the last message of a difference the actor reads for one device after a difference in parts; it is not on what the actor sends the devices as a batch is applied, and a device does not wait for it there. What it
  writes is judged by the versions it names, as from any device that has not heard of everything yet.
- **A batch is named once what it wrote has been sent**: by the last message of a difference that reaches the batch's versions, and not by one that
  ends before them.
- A socket that closes before the last leaves nothing of the parts, and the device connects and begins again from its cursor.
- **The actor does not wait without end.** It closes the socket of a device that has not asked for the next part for a time, or for which
  more would have to be kept than the actor allows. How long and how much are the actor's to say. The device has lost nothing but the parts it had aside.
- **A tombstone does not expire while a device that is being sent parts has still to be told of it.**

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
- keeps for the app the outcome of each operation removed that was not applied ([Kept outcomes](/docs/spec/device-state#kept-outcomes)),
  as the message says ([Batch result](/docs/spec/sending#batch-result)),
  and otherwise that it was **removed**;
- adds the versions the batch took to its *own versions*, and drops those no operation left in the outbox needs
  ([When a batch is confirmed](/docs/spec/sending#when-a-batch-is-confirmed)).

A batch still in flight once the device has caught up was not applied, and
is sent again.

This one rule covers every case:

- **The message was lost** (the socket closed after the actor applied the
  batch). The last message of catch-up names the batch, continuing or in
  a full resync. The values the batch wrote come by the same road, where
  nothing has been written over them since.
- **The actor is not the one the device last spoke to**. The device is
  reset as the new actor's rows replace the old: its outbox is then empty and it has no
  in-flight batch.

The app is told **removed** of an operation only where no result will
come for it: once the actor has dropped what it kept
([Tombstone expiry](/docs/spec/actor-state#tombstone-expiry)), or at a
reset, of what was in flight.

## A database set back

A `last_batch` greater than the device's *last batch* names a batch this
database has no record of sending. Either the database was set back to an
earlier state, or another database has its client id. The seqs it gives
may be ones the actor has seen under other operations, and the actor would
take those for applied.

The device then does nothing with the welcome and closes the socket. It
must not send what is in its outbox under this client id.

It **goes on as a new client**, by itself or when the app says so. In one transaction the
device takes a new client id, and for every actor it syncs empties the
outbox, telling the app **removed** of every operation, has no in-flight
batch, and gives up its cursor. None is told *reset*: the database as it
was may have sent any of them. Each actor is then taken whole.

What this finds, and what it does not:

- **One database set back** is found wherever it matters. If `last_batch`
  is not greater, every operation the actor has applied from this client
  was already in the database at the moment it was set back to, under the same
  seq. The device goes on, and nothing is taken for another.
- **One set back and then opened by a build whose contract cannot read its
  outbox** is found too, but after the device was reset
  ([Contracts that differ](#contracts-that-differ)). An operation may then
  have been told *reset* though the database, as it was, had sent it.
- **A database copied and used in two places** is found by the one that
  connects after the other's batch was applied, with one exception: where
  it has itself sent a batch, not applied, of that number or a greater one.
  Then its operations up to that number are dropped as if applied.

So a database that is copied stays outside what is promised
([What can go wrong](/docs/architecture/failure-model#taken-for-granted)).

## Reset

A device is **reset** for one actor when what it recorded for that actor
can no longer be sent to it:

- a full resync from an actor whose id is not the one the device holds is complete: the
  actor is another ([An actor set back](/docs/spec/actor-state#an-actor-set-back)), and the
  outbox was made on rows and versions that actor does not have. It is done then, and not when the welcome is
  read, since the app may write in between, on the rows of the actor before: such a write names versions of that actor
  too;
- a full resync is complete whose `identity` is not the *synced identity* the device had: the
  person was removed and let in again, and what they wrote as the member they were is not sent unasked. The actor is the same one, so the results it
  kept are told first, as after any catch-up, and what is still in the outbox was not applied: all of it is told *reset*;
- the app opens the database with a manifest under which the outbox would
  not say what it said ([Contracts that differ](#contracts-that-differ));
- the app lets go of the actor ([Letting go of an actor](#letting-go-of-an-actor)).

In one transaction the device:

- keeps for the app the outcome of every operation in that actor's outbox ([Kept outcomes](/docs/spec/device-state#kept-outcomes)): **removed** for one of the in-flight
  batch, which may have been applied; **reset** for every other, which
  was never sent;
- empties that actor's outbox, and has no in-flight batch for it;
- gives up its cursor, and where the actor is another, its
  *seen-through version*.

It keeps its rows until a full resync has replaced them, which for another actor is at once, and its wanted
partitions. The app then sees the confirmed rows alone. Nothing of
another actor's is touched, nor any table that is not synced.

A reset does not try to carry anything over. What the app does with the
operations it is handed (writes them again, shows them, drops them) is
the app's; written again, they are new operations like any other.

A device that has never been welcomed by an actor is not reset on first
meeting one: it holds no actor id, and its outbox is sent.

## Letting go of an actor

A device that only disconnects keeps everything, and continues from its
cursor when it connects again. A device **lets go** of an actor when it is
to hold it no more.

It does not where that would lose what the actor may not have, unless the app says that it may be
lost. That is so while the actor's outbox holds an operation, in flight or not, or the device keeps an
attachment it made for the actor and has not been told is stored, one refused among them
([What the device does](/docs/spec/attachments#what-the-device-does)). The app is told which of
the two, and nothing changes.

Otherwise, in one transaction with that check, it:

- is reset for that actor ([Reset](#reset)), and so keeps for the app the outcome of
  every operation in its outbox;
- removes the actor's rows, and all else it keeps for that actor but those outcomes, what it knows of its attachments
  with it ([Device state](/docs/spec/device-state)).

The bytes of the actor's attachments are outside the database. They are removed from the store once the
transaction has committed, and where the device stops before that is done, when it next starts.

Letting go of a partition is another thing: the actor is still held, and what
the outbox holds is sent ([Device state](/docs/spec/device-state)).

The socket is closed before the rows are removed, whichever process or tab of the device has it, and nothing that was still to be read from it is
taken in: it would be changes to rows the device no longer has.

The actor is told nothing. A device that takes it up again begins as one
that never held it, with the client id and the *last seq* it has. *Last seq*
is not begun again: the actor still has the number of the last batch it applied
from this client, and would take a lower one for a batch it has applied.

## Contracts that differ

**At hello.** An actor welcomes a device whose contract digest is its
own, or that of a manifest it takes
([A manifest an actor may take](/docs/spec/definition#a-manifest-an-actor-may-take)).
Any other is answered **incompatible**. The answer says no more than
that: an actor cannot tell a build newer than itself from one too old.

A device told *incompatible* keeps its outbox, sends nothing, and tells
the app. It tries again, less and less often: the server may be between
two deploys, or the app may need updating.

**With an open socket.** The actor keeps, with each socket, the digest
of its hello. Whenever the actor starts (woken from sleep, or running
new code), before it reads from a socket or sends to one, it closes
every socket whose digest it would not welcome now. So no push is ever
read, and no change sent, across contracts that differ, and a push
needs to carry no digest.

**Before the actor.** The app's Worker may answer *incompatible* itself,
without waking the actor. That saves a wake and decides nothing: Workers
of two builds can run at once, and the actor's answer is the one that
counts.

**When the app's manifest changes.** A device keeps, for each actor, the
manifest it last caught up under
([Device state](/docs/spec/device-state)). When the app opens the
database with another:

- if an actor with the new manifest could take the kept one, the outbox
  says under the new what it said under the old. The device gives up its
  cursor and takes the actor whole, so that columns it used to drop
  arrive. The outbox is kept and sent;
- otherwise the device is reset for that actor.
