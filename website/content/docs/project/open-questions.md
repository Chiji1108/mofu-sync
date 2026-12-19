---
title: Open questions
---

- What the model in [Confirmed and pending](/docs/architecture/confirmed-and-pending)
  leaves out ([the protocol's list](/docs/spec/open)), and whether a
  device that was away for a long time from a busy paged table should be
  skipped ahead to its newest page, which the protocol no longer does.
- What it costs a device to keep the confirmed row next to each row its
  outbox names, and to recompute that row when something arrives: the
  trigger's extra write, measured together with the rest of the triggers'
  cost.
- How everything an ended actor stored is deleted, except its mark
  ([The app's sync actors](/docs/architecture/actors#not-yet-known)); and whether a client that has not been seen for a long time may be dropped from an actor
  ([What stays](/docs/architecture/invariants#what-stays)).
- What begins and ends and has no name ([Lifecycles](/docs/architecture/lifecycles#what-has-no-name-yet)): an
  app transaction on a device.
- A column restarted ([Restarting a column](/docs/architecture/conflicts#restarting-a-column)):
  - each of the model's operations writes one column, and the model joins
    none. The specification says that an update of several columns loses
    only the restarted one, and that writes made before and after a column
    restart are never joined. The model does not check either;
  - how a client hands the app a merging column's new document, and what
    a Yjs binding does with the editor that held the old one;
  - what an app shows for a write answered `reset`: the reason is clear,
    the wording is up to the app;
- What writing the server's API as types turned up
  ([The proposed API](/docs/reference/packages#the-proposed-api)):
  - whether the app's own writes on the server could be plain Drizzle
    writes, recorded by triggers as on a device, instead of calls to Mofu
    that name a row by its key's columns;
  - how a row names its parent when the parent's key has several columns.
    Drizzle's types do not carry such a key, so the order of the columns is
    checked only when the actor starts;
  - the types do not express that only an insert may say whom a row
    excludes;
  - whether the caller's identity is always resolved in the Worker, as it
    is now, or may also be resolved in the actor.
- What writing the devices' API turned up
  ([The proposed API](/docs/reference/packages#the-proposed-api)):
  - a composite primary key is declared differently in each library:
    SeaORM and Room declare it on the entity, and the SQLiteData table in
    the example declares none and leaves it to wherever the table is
    created. Two of the three sketches pass a row's key to Mofu as text,
    which is not enough for such a key;
  - a partition is named by one text value in Swift, Kotlin and Rust. In JavaScript it may also be a number, and it is
    omitted for a table that is paged and not partitioned;
  - Room does not use a column's default when an entity is inserted, so
    there a counter's default of 0 is the entity's own value, and the
    check must compare the database, as it already does;
  - Room's documentation does not say whether an app may create triggers
    on Room's tables. The client depends on it, and it has to be tried.
- Presence and broadcast ([Presence and broadcast](/docs/architecture/presence-and-broadcast))
  are in the design, the protocol ([its page](/docs/spec/presence-and-broadcast)),
  the model, the server and the browser client. Still open:
  - a connection's presences are kept with its socket, including while the object sleeps, which was tried in `workerd`. Whether the 4,000
    bytes the server allows always fit there was not tried;
  - what waking for each message costs, compared with writing a row, is
    not known;
  - whether the actor should send only to some sockets (those with a
    channel open). A socket can carry tags to send by, but a tag is set
    when the socket connects, and what a person looks at changes later;
  - how often a client may send a presence, and whether the actor also
    enforces a limit against a client that sends more;
  - whether a socket that only reads rows should be sent presences at
    all, or should ask for them;
  - the calls in Swift, Kotlin and Rust are not written.
- The sync definition ([The sync definition](/docs/architecture/definition))
  is in the APIs of all four clients, the example, and the
  protocol's hello. Still open:
  - `mofu generate` is built, and the example's files are its output.
    `mofu check` runs the migrations that are SQL files, and `mofu breaking` compares the definitions with another commit's manifests. Not
    built: a check of Room's and SQLiteData's migrations, or of a migration over rows that already exist;
  - a manifest does not say whether a column has a default. A tool that
    compares two manifests therefore cannot tell a new column that is safe
    (one with a default) from one that is not, unless the column is
    nullable;
  - the native clients are not given a library for a merging column's
    format, as a JavaScript client is (`formats`). The example's native
    apps leave the `notes` column out of their tables;
  - a native app names the sync actor column by a string, and its tables
    are matched to the definition by name. A mistake in either is found
    only when Mofu starts;
  - a generated file and the client that receives it can come from
    different releases. The file states its format, and what a format
    change does to apps in the field is not written;
  - which differences between two manifests are safe is a list that has
    been reviewed by reading. The model has one definition throughout.
- Column strategies ([Conflict resolution](/docs/architecture/conflicts#column-strategies))
  are in the design, the protocol
  ([Column strategies](/docs/spec/definition#column-strategies)), the
  model (value resolutions, a set, a batch that changes nothing) and the
  proposed API. Still open:
  - a value written many times while offline is sent that many times.
    The number of bytes this adds up to, and the largest batch, are not
    measured;
  - a counter whose sum does not fit in 64 bits is rejected, and the
    device has no way to say so before it sends;
  - a key of a `map()` holds a text, a number, true, false or null, and
    two keys are the same key when they are the same value of the same
    kind ([Definition](/docs/spec/definition)). There is no map of maps:
    an app that wants one writes its keys as paths, or keeps a document;
  - `any()`, `all()` and `resolve()` are in the API; the model
    runs *overwrite*, *reject*, *latest edit*, *first*, *max* and *min*;
  - what a device may show before the server answers. It shows what its
    app wrote. Sending it the resolution as a hint, for a closer
    prediction, would not change the contract, and is not designed;
  - `text()`, `list()` and `json()` are named and not designed. What a
    write did to a text cannot be derived from the text before and after.
- Columns that merge ([Conflict resolution](/docs/architecture/conflicts#columns-that-merge))
  are in the design, the protocol
  ([A column that merges](/docs/spec/device-state#a-column-that-merges)),
  the model, the server and the browser client. Still open:
  - the model's document is a set merged by union. That a library's own
    merge has the properties the rules need (any order, and merging twice
    gives the same result) is taken on trust;
  - a save that the check refuses, while a later save of the same
    document waits, is sent again with the later one ([Open questions](/docs/spec/open));
  - whether Yjs in JavaScript and yrs produce the same bytes for the same
    merge. One rule used on both sides needs this as soon as a client is
    not JavaScript;
  - the largest row a Durable Object's SQLite holds, and the largest
    record downstream, bound a document. Neither is written here yet;
  - Yjs in Swift and Kotlin has not been looked into, so the example's
    three native apps leave the column out.
- The line between a client's core and its two parts
  ([Packages](/docs/reference/packages#the-three-parts-of-a-client))
  is written once, for JavaScript, and has been used with one SQLite and
  one library. Whether it holds for a second of each (expo-sqlite, for
  example) is not known. Neither is what it looks like in Swift, Kotlin
  and Rust, where it is inside one package.
- Whether the server is split the same way: `@mofu-sync/drizzle` for the
  tables, and `@mofu-sync/durable-objects` for a Durable Object's SQLite
  alone. The tables' part differs on the server (checks, rules for
  conflicts), so it may be a second entry point of the same package rather
  than the same code.
- What is not yet known about the browser
  ([On the device](/docs/architecture/device#in-a-browser)). SQLocal's
  documentation was read in December 2026; none of this was tried.
  - Triggers work, and a trigger can call back into the page, but only
    for writes made on the same connection. How the tab that sends learns
    of a write made in another tab has to be settled: one way is SQLocal's
    reactive queries, which cross tabs, and the other is a lock and a
    channel of Mofu's own.
  - SQLocal's transaction is what keeps several statements together;
    Drizzle's own is said not to keep other queries out. What Mofu
    writes when a message arrives must be one transaction, so it goes
    through SQLocal's.
  - The documentation says nothing about what happens when two tabs write
    one file at the same moment.
  - The page must be served cross-origin isolated (two headers). The
    demo on this site needs them on that page, and a page served that way
    cannot load some things from other origins.
  - Whether a cleared database can be told apart from a new one. If the
    browser keeps a small mark elsewhere (local storage), the app could
    at least be told that something was lost.
- What is not yet known about downstream: how K2, D1, Vectorize and Workers AI behave together, the stream's
  cost, and how long to wait before delivering ([Downstream](/docs/architecture/downstream#not-yet-known)).
- Attachments are built on the server and in the browser client, and have run only against the R2 that Miniflare
  runs. What is not yet known about them is on
  [their page](/docs/architecture/attachments#not-yet-known). The first
  thing to settle: what asking the actor on each request costs for a video.
- The limits on what is synced are decided ([Limits](/docs/architecture/tables#limits));
  the largest message and page that follow from them
  are not yet numbers ([the specification's open points](/docs/spec/open)).
- Whether Room on a phone sees Mofu's writes as Room on a Mac does, where it was
  tried ([Noticing](/docs/architecture/device#noticing)).
- What ordering by arrival costs on a phone, in time and battery, in two
  cases: a channel held a long way back, and a channel open while other
  tables change often, where each change runs its query again
  ([The order rows arrived in](/docs/architecture/device#the-order-rows-arrived-in)).
  This has to be measured before the first release, because the table it
  reads is in the schema of every app that uses Room.
- Hearing a commit on the sqlx connections that SeaORM hands out
  ([Noticing](/docs/architecture/device#noticing)). sqlx has a commit hook
  for a connection and a callback for every new connection of a pool, and
  SeaORM takes a pool that the app has built. The two have not been tried
  together.
- How an app opens an atomic transaction in Swift, Kotlin and Rust. In TypeScript,
  `actor.atomic(body)` hands the app the transaction of the package for its SQLite, and what is
  written in it to that actor's rows is applied all or none. Inside one, a write of a document is refused, and so is a write to
  another sync actor's rows ([Open questions](/docs/spec/open)).
- What an actor costs on Cloudflare itself. Rows read and written, memory and time are
  [measured](/docs/architecture/cost#measured) in workerd on a laptop. A large transaction and a rebuild of computed rows were [timed there once](/docs/architecture/cost#measured). Still to be tried on Cloudflare:
  the memory that parts take when many devices come back at once on slow links or with a larger database
  ([20 on a fast one lived](/docs/project/catch-up-compared#on-cloudflare)), and that an index is billed as the rows it counts.
- The space a device needs to set aside the parts of a difference ([the specification's open points](/docs/spec/open)). A device that is sent parts
  while rows are overwritten now reaches its end: the last device being sent parts is not closed for the space its copies take
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
- An entry of the event log is one SQLite row, 2 MB at most. A row near that size, changed while `changed` throws, does not fit together with what
  it held before, and its transaction fails.
- What the triggers cost the app's writes on a device, measured, before the
  first client is built.
- Read rules that follow rows as they change (rows chosen by a
  condition). Not planned ([Partial sync](/docs/architecture/partial-sync)).
  What is fixed when a row is created is a separate matter, and is designed in
  [Where a row belongs](/docs/architecture/placement).
- What partitions, rows that follow a row and rows that exclude someone
  leave open: a long absence in a table with many partitions, what the
  actor does with a page of more bytes than it can send, and whether a
  deleted row may leave behind the rows that followed it
  ([What is not settled](/docs/architecture/placement#what-is-not-settled)).
- Observing a real app ([Observing](/docs/architecture/observing)): what
  each client must expose of its pending changes, whether watching a
  Durable Object keeps it awake, and who may watch a deployed one. The
  shape of what is observed was drawn from the model alone.
- The one retention period ([Terms](/docs/spec/terms#storage-and-recovery)), which is how long a delete is remembered. What an
  app should be told about it: it is also how long a device may be away and still continue, and how long a
  batch result is kept, so it decides when an operation can come back
  *removed*.
- **Data from before Mofu** ([Add sync to an app with existing data](/docs/guides/existing-data)).
  - The 30 seconds an actor has to start cover the whole copy, however small its parts. To be tried on
    Cloudflare: how many rows fit, and whether the parts stored before the actor was stopped are kept, so that the
    next start continues from them. This was tried only in its runtime on a laptop.
  - An old sync and Mofu side by side, for as long as apps that are not yet updated are in use: the old handlers writing through
    Mofu, the clocks they judge by when a Mofu device has written since, and a device moving from one to
    the other. Designed, and not run.
  - A table with a row for each field and a clock of its own (the shifts of the app that was tried), copied
    into one row with a column for each field. Only the chat was tried.
  - Several calls of `blockConcurrencyWhile` ran in the order they were made in that runtime.
    Cloudflare's documentation does not say that they do.
  - Whether the server may store a file itself, so that old files become attachments.
- **Mofu's columns on the server.**
  - How they are added and kept through the app's own migrations on the
    server: a migration that rebuilds a table drops them unless it runs
    through Mofu, and a tool that compares the database with the app's
    schema may want to remove them. Not tried with Drizzle's.
  - Whether a device should request the next page at once when a page comes back thin: a page is read
    and then filtered by each row's visibility, which no index helps. And whether 50 rows of a paged
    table and 1,000 of another are good page sizes where the app sets none: they are guesses.
  - How a fault in the check (a visibility that leaves the writer out)
    is reported on the server, and whether a device is told more than
    *rejected*.
- **Reset and contracts.** What a client's API hands the app, beyond its
  values, for an operation removed at a reset, and whether a client should
  offer to write them again. How often a device that was told
  *incompatible* tries again, and when it stops.
  Whether `mofu breaking` should warn about a change of resolution, which
  keeps the contract and changes what the server does. Whether a device
  that finds its own sync state broken should reset too: neither the
  specification nor the model has that cause.
- **What the first client found the API does not say.**
  - How a connection that has died without closing is noticed.
- **Holding, and what follows from it** ([Holding many, connected to some](/docs/architecture/device#holding-many-connected-to-some)). It was
  tried on SQLocal and Node's SQLite, in a copy of the client. Not tried, or not settled:
  - `hold()` in Swift, Kotlin and Rust, which are types only, and an iPhone app and its widget that hold from two processes;
  - that a server which does not answer is `offline` after ten seconds;
  - whether seven days is the right time to keep what nobody holds. It is a guess;
  - a device whose storage is full: what `load…` says, and what is given up first;
  - going back to a channel that was left shows its rows at once, with no empty state in between. That happened in 50 of 50 tries in Chrome, and failed once
    in 50 on a machine busy with other work. It is not promised;
  - hooks for Solid, which follow React's.
- **A row created and deleted before the server had either is still sent.** The server reads its contents, and so does whatever consumes the
  changes; and where the two fall into two batches, other devices are shown the row in between ([chapter 14](/docs/build/edit-and-unsend)). A
  device could leave both out where neither is in a batch yet. It could not where the insert is in a batch that may have arrived, so
  an app could promise no more than it can now. Whether having fewer such cases is worth a rule in the outbox is not settled.
- **Rows brought in by a key pile up.** The only way to release one is to release its whole partition, which a table that is
  not partitioned does not have. Whether the client should drop on its own what was brought in long ago.
- **The client marker.** Where it is kept depends on what each platform's
  documentation says, and not all of it was read. Android's guide says Auto Backup
  leaves out `getNoBackupFilesDir()`, and its rule for a transfer from
  device to device reads as leaving it out too. That an iOS keychain
  item for this device only does not move to a new phone, and that it
  can return on the same one, were not read at the source. All of it has
  to be tried on devices. Whether iOS should also keep a file that is
  left out of backup, to catch a phone erased and restored, which the
  keychain does not. Whether a desktop marker tied to the machine is
  worth having.
- The rest of [the protocol's own list](/docs/spec/open).
