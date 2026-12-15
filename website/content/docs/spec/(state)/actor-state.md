---
title: Actor state
---

What an actor keeps besides the app's rows, in the same database. Where
each is stored (a table of its own, or with the row it is of) is the
implementation's: nothing below is sent as it is stored.

- **actor id**: 16 random bytes, made when the actor's tables are first
  created, and made anew when the actor learns it was restored:
  it is no longer the actor its devices last spoke to.
- **epoch**: a number raised each time the actor is restored, as the actor
  read it when it last started. 0 in a new actor.
- **version**: a counter, 0 in a new actor. Every row change the actor
  applies takes the next number.
- **row versions**: for each row, the version at which it was inserted,
  its generation, and the generations of inserts coalesced into it.
- **visibility**: for each row not visible to all, whether it lists the
  identities it excludes or the only ones it is visible to, and the list.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **edit times**: for each column resolved by *latest edit*, when the value
  it holds was written, as the actor judged it. No device is sent it. A
  value written while the column was resolved otherwise has none. A column
  restart leaves it as it is: a write made before that does not reach the
  column, and one made after is not in conflict with it.
- **column generations**: for each column of a row that was restarted,
  the version at which it last was.
- **the change log**: for each transaction that changed synced tables (a
  batch applied, or a write of the app's on the server), one entry, or
  several where it is large ([Trimming the change log](#trimming-the-change-log)): the
  version the entry ends at, when it was made, the **changes**
  message the actor sent for it ([changes](/docs/spec/receiving#changes)),
  which of its row changes exclude whom, and for a batch, the
  client and the batch's number. Where the app is told of changes, also each row as it
  then was and what it held before: told again later
  ([When `changed` is called](/docs/architecture/server#when-changed-is-called)), it is told the same.
- **change log start**: the version before the oldest entry kept. 0 while nothing
  has been removed.
- **tombstones**: for each deleted row, its table, key, the generation
  that was deleted with those it listed, the version of the delete and
  when it was made, until it expires or the row is made again.
  A row deleted
  with its parent is not among them: the parent's absence answers for it.
- **attachments**: for each attachment granted or stored, its id, which
  of the two it is and since when, its size and media type, the
  identity it was granted to, its upload id, which is the object's name in
  storage, and for a grant, what storage calls the upload
  ([Attachments](/docs/spec/attachments)).
- **references**: which rows reference which attachment. It follows
  from the rows, and is kept so that it need not be worked out.
- **released objects**: the name in storage of each attachment released
  and of each upload given up, not yet deleted, and since when.
- **with each open socket**, kept by the host and not in the database:
  its client id, its identity, the contract digest of its hello, a number
  that names the socket while it is open, and the presences said on it
  ([Presence and broadcast](/docs/spec/presence-and-broadcast)).
- **clients**: for each client id, the number of the last batch applied
  from it, the actor's version before that batch and after it, the
  change result of each of its row changes ([Batch result](/docs/spec/sending#batch-result)),
  and when.

## Restore

An actor's database can be restored as it was, its id and its epoch with
it, and the actor is not told. So the epoch is also kept outside the
actor, where it is raised before the actor is restored
([The control plane](/docs/architecture/control-plane)).

Each time it starts, before it reads a message or sends anything out of
itself, the actor reads the epoch kept outside, and when it was last
raised: the time the actor was **last restored**, which is not in its
database and so is not set back with it
([Releasing and deleting](/docs/spec/attachments#releasing-and-deleting)).
If the epoch is greater than
its own, it keeps it, makes a new actor id, and closes every socket that was open. It does
not read the epoch again while it runs, so under one epoch its version
never goes back. A device then finds an
actor that is not the one it last spoke to, and is reset
([Reset](/docs/spec/connecting#reset)). How the
actor reads it is between it and its host, and is not a message of this
protocol.

The actor holds the latest state and judges every batch against it. The
change log is only how the actor knows which rows a device that was away
has missed something of
([Catch-up](/docs/spec/connecting#catch-up)).

## Trimming the change log

The app sets how long an entry is kept, and may set how much room the change log
may take. The actor removes entries oldest first, and *change log start* moves to
the version of the last one removed. An entry the app has not been told of
([When `changed` is called](/docs/architecture/server#when-changed-is-called)), or that a destination
which must not skip has not had, is not removed.

A device whose cursor is before *change log start* is sent the whole actor
([welcome, incompatible or refuse](/docs/spec/connecting#welcome-incompatible-or-refuse)), so every
device ends in the same state wherever *change log start* is.

**Every transaction is logged.** One whose row changes come to more than 1 MB is
several entries, cut between row changes, stored in that same transaction: all are kept or none. Each follows on from
the version the one before ended at. A single row change is never cut: one larger than
1 MB is an entry alone, and fits, since a row is 2 MB at most.

## Tombstone expiry

Devices learn of a delete from the change log. The tombstones are kept
for one thing: to answer *gone* to an insert made without knowing of the
delete ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)).
An insert made knowing of it is a new generation of the row, and is
applied.

The app sets a period, or says never. A tombstone expires when
the delete is older than the period.

What expiry changes:

- An *insert* whose key's tombstone has expired makes the row anew,
  whatever its device knew. The
  actor cannot tell it from the first insert of a row it never had. So the
  promise is: **an insert younger than the period, made without knowing
  of the delete, never brings back a deleted row; an older one may.** It can be older only if it was never
  sent: a device offline for longer than the period, or a table joined
  again with its rows kept.
- An *update* or *delete* of a row whose tombstone has expired is answered as for any missing
  row. Forgetting does not change it.

After the same period the actor may drop the batch result of a client's last
batch. It never drops the batch's number: that number is what keeps a
batch that is sent again, however late, from being applied twice.
