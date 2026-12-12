---
title: Open questions
---

- Whether every 64-bit integer survives the server. JavaScript's ordinary
  number cannot hold them all; either the server core is shown to carry them
  whole, or version 1 takes only integers a JavaScript number holds exactly.
  To be settled by trying it on a Durable Object.
- The largest page a device may ask for, and the largest it may be sent
  now that a page carries the rows that follow its rows.
- What it costs an actor to find a partition's rows in the order they
  arrived, and whether it keeps an index of its own for it.
- A row deleted with the rows that follow it: whether a table may ask
  that they stay.
- The largest entry of the change log, and whether several entries may
  share a row so that removing them writes less.
- How a composite primary key is kept as one value in Mofu's own tables.
  It must come out the same on the device, where a trigger writes it in
  SQL, and on the actor, for every value a key column may hold.
- Whether the app's check may set a column the change did not carry (a
  time of last edit, set by the server).
- Whether a batch can ask to be applied all or nothing. That alone would
  keep the changes of one transaction of the app's together: a device
  reads its outbox only between transactions, so a batch is always made of
  whole ones, and the actor's entry for a batch reaches other devices as
  one message. What it would not give is judging each transaction of a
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
- The largest message, and what a device does with a row that does not fit.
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
  set, merged by union); schemas; a socket of the same client still open.
- A write of a merging column that the app's check refuses, while a
  later write of the same column waits in the outbox, is sent again with
  that write ([A column that merges](/docs/spec/device-state#a-column-that-merges)).
  The check then meets it a second time. Whether that is enough, or the
  device must keep each write's document apart.
- The largest document a merging column may hold, and the largest merge payload.
  A row has a largest size in a Durable Object's SQLite, and a message
  has one too.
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
