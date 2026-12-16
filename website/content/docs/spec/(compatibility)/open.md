---
title: Open questions
---

- The largest message and page, in bytes. A row is
  2 MB at most ([Terms](/docs/spec/terms#data-model)), a host takes a
  message of 32 MiB, and the numbers follow from how many rows a batch,
  a page and a transaction may hold. A page also carries the rows that
  follow its rows.
- [Parts](/docs/spec/connecting#in-parts) of tables whose rows follow others, or that are paged: a parent written last comes in a later part than
  its child, and what a device holds of a partition bears on what it keeps. Parts are built and tried for tables held whole.
- **Parts that never end.** What is written while a device is sent parts comes again, so where as much is written between two parts as a part
  holds, there is always another, and until the last the device shows none of it and pushes nothing. Tried with 20,000 rows of some 300 bytes, 6 MB in
  7 parts: with 2,000 rows written again between two parts it took 17, and with 3,000 it had not ended after 200. What is to be promised, and
  how it is kept (parts that grow, writers that wait, a device begun again from a copy), is to be decided and tried
  with devices on slow connections.
- **The room a device needs for parts it keeps aside.** Beside the rows it has, it holds all that is sent until the last part: in a full resync as much as the actor's
  tables, and more where rows are deleted and made again meanwhile. To be measured on phones and in browsers, with what a device does where there is
  no room: it must keep its rows and its outbox, and tell the app.
- A device that does not ask for the next part: how long the actor waits. It holds nothing for it but where it had come to.
- How a row's size is counted alike on a device and on the actor, so
  that a device can tell before it sends.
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
- Whether a batch can ask to be applied all or nothing. That alone would
  keep the changes of one transaction of the app's together: a device
  reads its outbox only between transactions, so a batch is always made of
  whole ones, and what the actor makes of a batch reaches other devices as
  one change. What it would not give is judging each transaction of a
  batch apart. For that the outbox would have to say where each ends, which a
  trigger cannot see and a commit hook cannot write; and Room has no such
  hook.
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
  batch; a full resync sent in several messages; pages asked *after* an
  arrival version and *around* a key; the resolutions *any*, *all* and *server*; a map; a value the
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
- The largest presence. All the presences of a socket must fit in what
  the host keeps with it, which is read as 2KB and not tried. And how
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
