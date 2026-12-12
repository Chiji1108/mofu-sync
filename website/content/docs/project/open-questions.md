---
title: Open questions
---

- Whether every 64-bit integer survives the server, or the first version
  takes only integers a JavaScript number holds exactly ([Where the shape is written](/docs/architecture/tables#where-the-shape-is-written)).
- Whether Room 3 sees Mofu's writes without being told, and whether its
  `InvalidationTracker` will watch a table of Mofu's that is not an entity ([Noticing](/docs/architecture/device#noticing)).
- Hearing a commit on the sqlx connections SeaORM hands out
  ([Noticing](/docs/architecture/device#noticing)). sqlx has a commit hook
  for a connection and a call made for every new connection of a pool, and
  SeaORM takes a pool the app has built. Not yet tried together.
- Whether a batch may be applied all or nothing. That is what would make
  several rows the app wrote in one transaction arrive together or not at
  all ([Open questions](/docs/spec/open)).
- What Mofu's writes cost on a Durable Object, measured: rows written for
  each change and each batch, and whether an index over the newest version
  of each row earns its extra write (it saves reading every record when a
  device catches up; reads cost a thousandth of writes).
- What the triggers cost the app's writes on a device, measured, before the
  first client is built.
- Read rules finer than a whole sync actor. Rows chosen by a condition are
  not planned ([Partial sync](/docs/architecture/partial-sync)). One
  narrower case is open: a row kept from some identities, fixed when the
  row is made and never changed (a line from someone the reader had
  blocked when it was sent). Being fixed, it gives the server nothing to
  work out when rows change, as a partition does not. Two ways to try:
  - the sync actor leaves such a row out of what it sends those
    identities. That touches everything it sends (changes, catching up,
    pages), and needs a column the devices never see;
  - the row lives in its writer's sync actor, and the app passes it on to
    the reader's or does not
    ([From one sync actor to another](/docs/architecture/actor-to-actor)).
    Mofu stays as it is; the app keeps the chat twice.
- Tables divided into partitions by a column that is never changed
  ([What a device holds of a table](/docs/architecture/partial-sync#what-a-device-holds-of-a-table)).
  Not in the first version. To be settled before it is: how a device that
  starts over says which partitions it held, since the server cannot send
  a page of each without knowing; and what it costs the server to find a
  partition's rows in the order they arrived.
- Rows that go with a row of a paged table: the reactions to a line, the
  votes on a poll. A device should hold them for the lines it holds and no
  others, and their own arrival does not say that. The direction to try: a
  table names the row each of its rows goes with, by a column that is
  never changed, and its rows are held, sent and let go with that row. It
  is the rule of a partition again: where a row belongs never changes. A
  table keyed by the line and the person has such a column in its key.
  Until then such rows are a column of the line, or a table held whole.
- Files (pictures and other large values). Left to the app in the first
  version: it keeps them where it likes and syncs a reference.
- The rest of [the protocol's own list](/docs/spec/open).
