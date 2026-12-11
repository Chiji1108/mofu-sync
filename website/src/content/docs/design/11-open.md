---
title: "11. Open"
sidebar:
  order: 11
---

- Whether every 64-bit integer survives the server, or the first version
  takes only integers a JavaScript number holds exactly (section [3.1](/design/03-tables/#31-where-the-shape-is-written)).
- Whether Room sees Mofu's writes without being told (section [6.5](/design/06-on-the-device/#65-noticing)).
- Whether a commit can be heard on the sqlx connections SeaORM hands out
  (section [6.5](/design/06-on-the-device/#65-noticing)).
- Whether several rows the app wrote in one transaction can be made to
  arrive together or not at all.
- What Mofu's writes cost on a Durable Object, measured: rows written for
  each change and each batch, and whether an index over the newest version
  of each row earns its extra write (it saves reading every record when a
  device catches up; reads cost a thousandth of writes).
- What the triggers cost the app's writes on a device, measured, before the
  first client is built.
- Read rules finer than a whole sync actor. Not planned; see the end of
  section [3.6](/design/03-tables/#36-tables-too-large-to-hold-whole).
- Files (pictures and other large values). Left to the app in the first
  version: it keeps them where it likes and syncs a reference.
- The rest of [the protocol's own list](/protocol/12-open/).
