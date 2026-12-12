---
title: Actor state
---

Beside the app's tables, in the same database:

- **actor id**: 16 random bytes, made when the actor's tables are first
  created, and made anew when the actor learns it was put back from a
  copy: it is no longer the actor its devices last spoke to.
- **epoch**: the number of times the actor has been put back, as it was
  last told. 0 in a new actor.
- **version**: a counter, 0 in a new actor. Every row change the actor
  applies takes the next number.
- **row versions**: for each row, the version at which it was inserted,
  its generation, and the generations of inserts that met it.
- **kept from**: for each row that is kept from anyone, the identities.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **the change log**: for each transaction that changed synced tables (a
  batch applied, or a write of the app's on the server), one entry: the
  version the transaction ended at, when it was made, the **changes**
  message the actor sent for it ([changes](/docs/spec/receiving#changes)),
  which of its row changes are kept from whom, and for a batch, the
  client and the batch's number.
- **log start**: the version before the oldest entry kept. 0 while nothing
  has been removed.
- **deleted keys**: for each deleted row, its table, key, the generation
  that was deleted with those it listed, the version of the delete and
  when it was made, until the actor forgets it or the row is made again.
  A row deleted
  with its parent is not among them: the parent's absence answers for it.
- **with each open socket**, kept by the host and not in the database:
  its client id, its identity, a number that names the socket while it is
  open, and the presences said on it
  ([Presence and broadcast](/docs/spec/passed-on)).
- **clients**: for each client id, the number of the last batch applied
  from it, the actor's version before that batch and after it, what
  became of each of its row changes ([What became of a batch](/docs/spec/sending#what-became-of-a-batch)),
  and when.

## Put back from a copy

An actor's database can be put back as it was, its id and its epoch with
it, and the actor is not told. So the epoch is also kept outside the
actor, where it is raised before the actor is put back
([The control plane](/docs/architecture/control-plane)).

Before it welcomes a device, and before it sends anything else out of
itself, the actor is told the epoch kept outside. If that is greater than
its own, it keeps it and makes a new actor id. A device then finds an
actor that is not the one it last spoke to
([welcome or refuse](/docs/spec/connecting#welcome-or-refuse)). How the
actor is told is between it and its host, and is not a message of this
protocol.

The actor holds the latest state and judges every batch against it. The
change log is only how a device that was away is told what it missed
([Catching up](/docs/spec/connecting#catching-up)).

## Trimming the change log

The app sets how long an entry is kept, and may set how much room the log
may take. The actor removes entries oldest first, and *log start* moves to
the version of the last one removed.

A device whose cursor is before *log start* is sent the whole actor
([welcome or refuse](/docs/spec/connecting#welcome-or-refuse)), so every
device ends in the same state wherever *log start* is.

A transaction the actor does not log (one too large for an entry: a
migration of the app's that writes every row) empties the log. *Log start*
becomes the version it ended at, and the actor closes every socket, so
that each device reconnects and takes the actor whole.

## Forgetting deleted keys (tombstone expiry)

Devices learn of a delete from the change log. The deleted keys are kept
for one thing: to answer *gone* to an insert made without knowing of the
delete ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
An insert made knowing of it is a new generation of the row, and is
applied.

The app sets a period, or says never. The actor forgets a deleted key when
the delete is older than the period.

What forgetting changes:

- An *insert* whose key was deleted and forgotten makes the row anew,
  whatever its device knew. The
  actor cannot tell it from the first insert of a row it never had. So the
  promise is: **an insert younger than the period, made without knowing
  of the delete, never brings back a deleted row; an older one may.** It can be older only if it was never
  sent: a device offline for longer than the period, or a table joined
  again with its rows kept.
- An *update* or *delete* of a forgotten row is answered as for any missing
  row. Forgetting does not change it.

After the same period the actor may drop what became of a client's last
batch. It never drops the batch's number: that number is what tells a
database put back from a copy which of its operations were already
applied, however late it connects.
