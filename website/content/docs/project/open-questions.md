---
title: Open questions
---

- What the model of [Confirmed and pending](/docs/architecture/confirmed-and-pending)
  leaves out ([the protocol's list](/docs/spec/open)), and whether a
  device away for long in a busy paged table should be skipped ahead to
  its newest page, which the protocol no longer does.
- What it costs a device to keep the confirmed row beside each row its
  log names, and to work that row out again when something arrives: the
  trigger's extra write, measured with the rest of what the triggers cost.
- Whether a restart of a Durable Object closes every socket, on which
  [the control plane](/docs/architecture/control-plane#not-yet-known)
  rests; and whether a client long unseen may be dropped from an actor
  ([What stays](/docs/architecture/invariants#what-stays)).
- What writing the server's API as types turned up
  ([The proposed API](/docs/architecture/packages#the-proposed-api)):
  - whether the app's own writes on the server could be plain Drizzle
    writes, recorded by triggers as on a device, in place of calls to
    Mofu that name a row by its key's columns;
  - how a row names its parent where the parent's key is several
    columns, since Drizzle's types do not carry such a key and the order
    of the columns is then checked only when the actor starts;
  - whether one check for a table, given the kind of change, reads
    better than a function for each kind: only an insert may say whom a
    row is kept from, and the types do not say so;
  - whether who is asking is always settled in the Worker, as sketched,
    or may also be settled in the actor.
- What writing the devices' API turned up
  ([The proposed API](/docs/architecture/packages#the-proposed-api)):
  - a key of several columns reads differently in each library: SeaORM
    and Room declare it on the entity, and the SQLiteData table in the
    example declares none, leaving it to where the table is created. A
    row's key is passed to Mofu as text in two of the three sketches,
    which is not enough for such a key;
  - the name a device opens a sync actor by, the value of the column
    that holds a row's sync actor, and what the app's Worker routes by
    are one string in the example. Nothing yet says they must be, or
    checks that they are;
  - a partition is named by one text value. A partition column of
    another type is not yet sayable;
  - Room does not use a column's default when an entity is inserted, so
    a counter's default of 0 is the entity's own value there, and the
    check must compare the database, as it already does;
  - Room's documentation does not say whether an app may make triggers
    on Room's tables. The client rests on it, and it is to be tried.
- What is not yet known of the browser
  ([On the device](/docs/architecture/device#in-a-browser)). SQLocal's
  documentation was read in December 2026; none of this was tried.
  - Triggers work, and a trigger can call back into the page, but only
    for writes made on the same connection. How the tab that sends
    learns of a write made in another tab is to be settled: SQLocal's
    reactive queries cross tabs, and a lock and a channel of Mofu's own
    are the other way.
  - SQLocal's transaction is what keeps several statements together;
    Drizzle's own is said not to keep other queries out. What Mofu
    writes when a message arrives must be one transaction, so it goes
    through SQLocal's.
  - Nothing is said of what happens when two tabs write one file at the
    same moment.
  - The page must be served cross-origin isolated (two headers). The
    demo on this site needs them on that page, and a page so served
    cannot load some things from other origins.
  - Whether a cleared database can be told from a new one. If the
    browser keeps a small mark elsewhere (local storage), the app could
    at least be told that something was lost.
- What is not yet known of the layers outside the actor: the stream's
  cost, the shape of an entry on it, how a history has someone's data
  removed ([Downstream](/docs/architecture/downstream#not-yet-known)).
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
