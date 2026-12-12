---
title: Open questions
---

- Whether every 64-bit integer survives the server, or the first version
  takes only integers a JavaScript number holds exactly ([Where the shape is written](/docs/architecture/tables#where-the-shape-is-written)).
- Whether Room 3 sees Mofu's writes without being told, and whether its
  `InvalidationTracker` will watch a table of Mofu's that is not an entity ([Noticing](/docs/architecture/device#noticing)).
- Whether a commit can be heard on the sqlx connections SeaORM hands out
  ([Noticing](/docs/architecture/device#noticing)).
- Whether several rows the app wrote in one transaction can be made to
  arrive together or not at all.
- What Mofu's writes cost on a Durable Object, measured: rows written for
  each change and each batch, and whether an index over the newest version
  of each row earns its extra write (it saves reading every record when a
  device catches up; reads cost a thousandth of writes).
- What the triggers cost the app's writes on a device, measured, before the
  first client is built.
- Read rules finer than a whole sync actor. Not planned; see the end of
  [Partial sync](/docs/architecture/partial-sync).
- Files (pictures and other large values). Left to the app in the first
  version: it keeps them where it likes and syncs a reference.
- The rest of [the protocol's own list](/docs/spec/open).
