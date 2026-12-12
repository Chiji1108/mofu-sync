---
title: Open questions
---

- Whether the three rules of [Confirmed and pending](/docs/architecture/confirmed-and-pending)
  hold when run as a model, and two things they leave: whether a device's
  own change may reach it only in the line of everyone's changes, with an
  answer that carries no values; and what an edit is judged against when
  it was made on top of an edit not yet answered.
- What it costs a device to keep the confirmed row beside each row its
  log names, and to work that row out again when something arrives: the
  trigger's extra write, measured with the rest of what the triggers cost.
- Whether Mofu should hand the app what it removes from the change log,
  so that an app that wants a history can keep one where it likes (R2,
  say). Mofu would keep none itself, as now
  ([Reserved for later](/docs/spec/reserved)).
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
- Read rules that follow rows as they change (rows chosen by a
  condition). Not planned ([Partial sync](/docs/architecture/partial-sync)).
  What is fixed when a row is made is another matter, and is designed in
  [Where a row belongs](/docs/architecture/placement).
- What partitions, rows that go with a row and rows kept from someone
  leave open: the cost of finding a partition's rows by arrival, a long
  absence in a table of many partitions, the size of a page that carries
  more than its own rows, and whether a deleted row may leave the rows
  that went with it ([What is not settled](/docs/architecture/placement#what-is-not-settled)).
- Files (pictures and other large values). Left to the app in the first
  version: it keeps them where it likes and syncs a reference.
- The rest of [the protocol's own list](/docs/spec/open).
