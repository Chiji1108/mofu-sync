---
title: Open questions
---

- The largest message, in bytes. A row is
  2 MB at most ([Terms](/docs/spec/terms#data-model)), and a host takes a
  message of 32 MiB. What the implementations do: a device closes a batch at about 1 MB of operations as UTF-8, with what their documents send, and an
  operation alone may be larger, though not past 32 MiB, as its values are a row's; a batch sent again is sent as it was the first time. An actor sends a difference in parts of about 1 MB as UTF-8, and ends a page before a row that has no room in it with all that follow it; a row with all that follow it is never more than itself and 2 MB
  ([Terms](/docs/spec/terms#data-model)). The protocol names no figure for a message.
- **A page in parts.** It was built and taken out again: the actor kept a place within one row's family with each connection, a difference in flight waited for it,
  and a device still had to hold every part. A bound on what follows a row took its place
  ([How many rows may follow one](/docs/architecture/placement#how-many-rows-may-follow-one)).
- **The room a device needs for a difference it keeps aside.** The client keeps the parts in a table of its database until the last, and takes them in a
  table at a time and a thousand rows at a time. The keys of the rows it goes through are in a table of its database too, so the room in memory is that of a thousand rows, however
  many there are. Tried on SQLite in Node with a file: 1,600,000 small rows were taken in by a process whose heap may be 64 MB, with a heap of about 50 MB, the same as for
  100,000; a message that is not in parts is still held whole, as it came. On disk it needs the difference once more beside the rows, and their keys, until it is taken in. To be measured on phones and in browsers, with what a device
  does where there is no room: it must keep its rows and its outbox, and tell the app.
- **A device too slow for the room an actor gives it.** The actor that is built closes such a device only while another is being sent parts too, so one of them
  always comes to its end and a device that begins again is not closed for ever. What it keeps for the last one is not bounded but by the difference itself: an actor whose
  storage is nearly full has no room for that, and what happens then was not tried. A device that is sent changes faster than its link carries them never catches up, in any design.
- How a device learns that a merging column's document is near the
  largest row, in time for the app to have the column restarted.
- What it costs an actor to find a partition's rows in the order they
  arrived, and whether it keeps an index of its own for it.
- A row deleted with the rows that follow it: whether a table may ask
  that they stay.
- How many tombstones a key that is deleted and made again many times may leave, where they expire late or never: each
  life leaves one. Whether the actor may join those of one key is not designed.
- How a composite primary key is kept as one value in Mofu's own tables.
  It must come out the same on the device, where a trigger writes it in
  SQL, and on the actor, for every value a key column may hold. On the
  device the table an app orders by writes it with SQLite's `quote`
  ([The order rows arrived in](/docs/architecture/device#the-order-rows-arrived-in)).
  Whether the actor does the same, and what becomes of a text that holds a NUL,
  is not settled.
- Whether the app's check may set a column the change did not carry (a
  time of last edit, set by the server).
- An atomic transaction and a merging column. A write of a document is said by the
  operation that already waits for that document, where one does
  ([A column that merges](/docs/spec/device-state#a-column-that-merges)), and what it sends is worked out
  as it is sent. So it could be neither kept in the transaction nor counted in its size, and the device
  refuses it there. Whether such a write should make an operation of its own, with what it sends kept, is not settled.
- An atomic transaction is of one sync actor, and a write in it to the rows of another is refused. Writes to the rows of two
  actors that stand or fall together are not there, and nothing here could give them:
  no actor judges what another holds.
- How an app opens an atomic transaction where the app's own transaction
  is not handed to it by a call of Mofu's: Room, SwiftData and SeaORM each
  open theirs in their own way. The mark is a row written inside the
  transaction, which any of them can write; what the call looks like in each
  is not settled.
- A row replaced without a delete being seen (`INSERT OR REPLACE` does
  this unless SQLite is told to run the delete triggers). Seen, it is a
  delete and an insert of a new generation. Unseen, the device must tell
  it from an update: whether its triggers can, in each of the three
  libraries.
- How a generation is made in a trigger (`randomblob(8)`), and whether 8
  bytes for each row on both sides, and with each update and delete on
  the wire, is worth weighing.
- An operation recorded after a database was restored, before the device
  first connects, while its clock stands behind the seqs the lost database
  gave ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).
  It is removed as if applied, and the app is told.
- What a device should do when its cursor is ahead of the actor. This draft
  resyncs it in full, which removes the device's rows the actor no longer has.
- Two databases with one client id, both in use (a copy restored on a
  second machine). Each finds the other's batches at the actor and takes
  itself for restored.
- What the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked)
  does not cover, and so has only been read: operations joined in a
  batch; what is sent in parts, and a page that comes between them (the server's and the client's tests do); the resolutions *any*, *all* and *server*; a value the
  app's check corrects; a format's own merge (the model's document is a
  set, merged by union); schemas.
- A write of a merging column that the app's check refuses, while a
  later write of the same column waits in the outbox, is sent again with
  that write ([A column that merges](/docs/spec/device-state#a-column-that-merges)).
  The check then meets it a second time. Whether that is enough, or the
  device must keep each write's document apart.
- The largest merge payload. The document it is merged into is bounded
  by its row.
- Whether a merging column takes a version when a merge payload is merged. No
  device reads one: nothing is judged against it.
- The largest presence. The server that is built keeps 4,000 bytes of
  JSON for all of a socket's, each counted as [what is relayed](/docs/spec/presence-and-broadcast) is, and passes over what does not fit; the protocol names no figure. And how
  often a device may say one before the actor passes over the rest.
- Whether a rejected `say` should be told to its sender.
- Which differences between two manifests an actor may take
  ([Definition](/docs/spec/definition#a-manifest-an-actor-may-take)).
  The list has been read, and the model has one manifest throughout.
- The digest is worked out in one place, the generator and the server's
  package, and so by one implementation. Whether it should still be
  given by vectors.
- Whether hello should carry the manifest and not only its digest, so
  that an actor can say what differs.
- A device cannot work out what a function rule or the app's check will
  do. Until the confirmed row arrives the app sees its own value.
- An insert that meets a row made long ago, in a paged table, outside
  every range the device holds. Once confirmed the device does not hold
  the row, and the app no longer sees it, though it is told the insert
  was coalesced. Whether the device should then ask for the row by its key.
- Whether a full resync, which sends every row of every table held whole,
  should be lighter ([Reserved for later](/docs/spec/reserved)).
- A grant a row references has no end, so an attachment whose device
  never comes back is granted for as long as the row is there. Whether
  the actor should end it after a time, and what a reference to it then
  is.
- How long a device may go on sending the parts of one attachment at
  once, and how many at a time.
- How the app's code on the server stores an attachment of its own.
- Whether a reference should take members a later version adds, where
  this draft *rejects* any it does not know.
