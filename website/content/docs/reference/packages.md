---
title: Packages
---

| Where | Name | Sits inside |
| --- | --- | --- |
| npm | `@mofu-sync/server` | nothing: the server's core, apart from any host |
| npm | `@mofu-sync/durable-objects` | Durable Objects, with Drizzle tables; and where an app has files or a stream, the R2 bucket or K2 stream it is given |
| npm | `@mofu-sync/definition` | nothing: a sync definition as data, its encoding and its digest |
| npm | `@mofu-sync/cli` | the `mofu` command: `generate` writes the sync definition for every client, `check` runs the devices' migrations and compares ([Generating it](/docs/architecture/definition#generating-it)) |
| npm | `@mofu-sync/yjs` | Yjs: a column that holds a document and merges, on the server and in a JavaScript client |
| npm | `@mofu-sync/opfs` | a browser's own file system: where a JavaScript client keeps the bytes of attachments. The native clients keep them in a directory |
| npm | `@mofu-sync/d1` | D1: the reader that keeps the actors' rows as tables to query across them |
| npm | `@mofu-sync/client` | nothing: the core of a JavaScript client |
| npm | `@mofu-sync/react` | React: hooks that hold what a screen shows |
| npm | `@mofu-sync/vue` | Vue: the same, as composables |
| npm | `@mofu-sync/svelte` | Svelte: the same, for Svelte 5 |
| npm | `@mofu-sync/solid` | Solid: the same, for Solid 2 |
| npm | `@mofu-sync/sqlocal` | SQLocal: SQLite in a browser |
| npm | `@mofu-sync/drizzle` | Drizzle: `synced()`, which says beside a table how it is synced, and `define()`, which makes the sync definition of a schema |
| crates.io | `mofu-sync` | nothing: the Rust client's core |
| crates.io | `mofu-seaorm` | SeaORM 2.0 and later, and its entities |
| Swift | `MofuSQLiteData`, from this repository | SQLiteData and its `@Table` |
| Maven | `dev.mofusync:mofu-room` | Room 3.0 and later (`androidx.room3`), and its `@Entity` |

`MofuSQLiteData` writes through the GRDB database that SQLiteData hands the
app, so its insides are GRDB. Its API is SQLiteData's all the same. A package
for apps that use GRDB alone can be cut out of it when someone needs one.
`mofu-seaorm` stands the same way to sqlx, which SeaORM sits on.

Sync needs `@mofu-sync/durable-objects` on the server, and `@mofu-sync/drizzle` to say what is synced. `@mofu-sync/d1` is
for an app that asks across its actors ([Downstream](/docs/architecture/downstream)).

There is no package for R2, K2 or a sign-in. A bucket and a stream are bindings the app has already, and are given to `mofu()` as they
are. Who is asking is one string, which the app's Worker has from whatever sign-in it uses and gives to `routeSync`
([Sync actors and identities](/docs/architecture/concepts)): with Better Auth it is a line.

`@mofu-sync/react`, `@mofu-sync/vue`, `@mofu-sync/svelte` and `@mofu-sync/solid` are each a few lines over the client, and the
same three functions. SwiftUI and Compose need no
package, since the platform's own ways to begin and end a task are all there is to it: [SwiftUI](/docs/guides/swiftui),
[Compose](/docs/guides/compose).

The four clients (`@mofu-sync/client` with `sqlocal` and `drizzle`,
`MofuSQLiteData`, `mofu-room`, `mofu-seaorm`) have one API: the same calls, with the same names and the
same meaning, written the way each language writes them. All four are
called asynchronously, as
their libraries are. Where a language cannot say something (Room has no
typed way to point at a column, so it takes a name), that client differs
there and nowhere else.

## The proposed API

Code on these pages that carries a file's name is taken from
[the example app](/docs/build) in `examples/workspace`. In TypeScript
it is written against the packages themselves; the
native clients are declarations in `packages/api`, with nothing behind them. The names and shapes are
proposals until the first release; what declarations are for is to find, before
anything is built, what reads badly and what cannot be said.

| | Written against | Compiled |
| --- | --- | --- |
| The server | Drizzle 0.44 and the Workers types | yes, with what the types must refuse |
| The browser app | SQLocal 0.18 and Drizzle 0.44, as three packages | yes, with what the types must refuse |
| The desktop app | SeaORM 2.0 | yes |
| The iPhone app | SQLiteData 1 | yes |
| The Android app | Room 3.0, with the Android Gradle plugin 9.5 | yes |

A check fails when a block on the site is not in the example.

## Built

In `packages/`, with tests. None is published.

| | What is there |
| --- | --- |
| `definition` | a definition's encoding and digest, and whether one only adds to another; the messages of a socket as protobuf, written and read |
| `drizzle` | `synced`, `define`, the column strategies, a device's `arrival` and `isPending` |
| `yjs` | the Yjs format |
| `cli` | `mofu generate`, `mofu check` and `mofu breaking` |
| `server` | the core: tables held whole, by the partition and by the page, rows that follow a row, values, counters and documents; catch-up, full resync, parts of one moment with their time limit and room, visibility, tombstones, column restarts; who may connect and write, asked again where the app says, and memberships; a check that corrects values; presence and broadcast; ending an actor; the event log and what `onChange` is given |
| `durable-objects` | `mofu()`, `SyncActor` and `routeSync` over the core: its storage, hibernating sockets, the alarm, the app's own writes through Drizzle |
| `client` | `mofu()`: several definitions, and tables named as the app's schema has them; the app's migrations with Mofu's triggers off; the outbox, confirmed rows, catch-up and parts; `hold`, `status` and `connection`, partitions and pages; documents, presence and broadcast for every tab of a device; failed changes kept until the app has dealt with them, `pending`, and taking an actor off the device; a database of one identity |
| `react` | `useLive`, `useActor`, `usePartition` |
| `sqlocal` | `database` for SQLocal: one of the tabs of a file connects, for what any of them holds, and the others write and see what arrives. `migrations`, for an app with no way of its own to run Drizzle Kit's files |

### Trials

In `packages/` too, with tests, and not yet a part of what Mofu promises: their names and their form may change, or they may go.
[The example app](/docs/build) uses all three.

| | What is there |
| --- | --- |
| `copy`, said with `drizzle` and done by `durable-objects` | rows of one sync actor kept as rows of another's, where a column names it ([From one sync actor to another](/docs/architecture/actor-to-actor)) |
| `writers`, of `durable-objects` | what is told of each change before `onChange` and writes tables of its own, which the actor makes sure are the server's alone to write |
| `derived` | rows worked out from other rows and kept as rows a device is sent: `aggregate`, `top` and `materialize`, with `check` and `rebuild` |

### Not there yet

What an app asks for of these is refused as it starts, with a message that names it.

- **On the server**: `attachments` are built, with the R2 that Miniflare runs. `downstream` and its reader, `@mofu-sync/d1`, are built. On Cloudflare each was run once, by one small workspace.
- **In the client**: `attachments` are built in the browser's client, with `@mofu-sync/opfs`; the native clients have none.

And these are not refused, but missing:

- **Keepalive.** No device sends `ping`, and no host answers it ([Staying connected](/docs/spec/keepalive)).
- **Drizzle's `casing` option**, on a device. A column is written under the name it has in SQLite.

How it is checked:

- **The model runs beside the core, step by step.** The core is given what the model's actor is given, on real SQLite, and its messages go
  to the model's devices. The two must hold the same after every step: in all 109 [vectors](/docs/spec/test-vectors) (those the client runs are the 104 that
  let go of nothing but a head and relay nothing), and in random histories of three devices.
- **In workerd**, the runtime Cloudflare runs, the actor is stopped again and again while devices write, killed inside `changed`, put to sleep, also between two parts, and given a transaction of 50,000 rows. A device that stops asking for parts is closed by the alarm. Nothing was applied twice or lost. Someone is removed while connected, while the actor sleeps, just before it stops, and in a
  transaction that fails.
- **The example app runs in a browser**, on these packages and nothing in their place: its own screens, queries and checks, with several devices side by side, used
  by its buttons and boxes. It is unread messages, gaps, reactions, messages that wait, are edited or are refused, who is typing, a finished task cheered and on a person's own list, notes two people write at once, and signing out with
  several tabs open, and a picture sent with a message and read by another device from the R2 that Miniflare runs. Who is signed in is said in the address there: many people are in one browser, which a cookie cannot say.
- **The example's own Worker is run from signing up to a file**, in workerd with the D1 and R2 that Miniflare runs: two people sign up with Better Auth, one makes a workspace and
  invites the other, a task given to him comes to his own actor, a file of 9 MiB goes to the bucket in parts and is read by him, and removed he is let in no more. The devices
  there are the client on Node's SQLite with a token, and no screen: the page where a person signs in is tried by no test. What the actors tell goes to `server/local.ts`, which keeps nothing, as there is no stream of K2 on one's own machine.
- **An app that had no sync gains it** in a browser, with databases from before ([what was tried](/docs/guides/existing-data#what-was-tried)), in the same way.
- **The client runs beside the model too**, on real SQLite: after every step its outbox, its confirmed rows, what the app sees, what it
  sends and what it tells the app must be the model's. It is then run against the core, with both sides writing between the parts of a difference and rooms taken up, scrolled back and let go of meanwhile, and over
  real sockets against the actor in workerd, which is killed as they write.
- **What several tabs hold** is tried in random histories: up to three tabs of one database are opened, closed and killed, hold, load, let go and take the actor off the device, with and without a network and access, over days. 12,000 of them passed.
- **In a Chrome with no window**, the client runs on SQLocal: two devices, two tabs of one file, a room one tab holds and the other brings in, an actor taken off the device by the tab that is not connected, a tab killed without a word, and a first view of 20,000 rows written to as it comes.
- **On Cloudflare itself** the actor was run briefly, with up to 20 new devices at once ([what was seen](/docs/project/catch-up-compared#on-cloudflare)), and the example app once, by hand, with one workspace and one person: sign-in, sync, files, the stream and both searches ([what it cost](/docs/architecture/cost#measured)).

## The three parts of a client

A client is a core and two parts that fit it to the app.

| Part | What it is | Examples |
| --- | --- | --- |
| The core | The protocol, the outbox, the one rule for applying a change. One for each language | `@mofu-sync/client`, `mofu-sync` |
| For the SQLite the app runs on | The connection, and what watches it | SQLocal, expo-sqlite, GRDB, sqlx |
| For the library the tables are declared in | The tables' names, columns and keys, in the library's own types | Drizzle, SQLiteData, SeaORM |

The two are not rivals: SQLocal and Drizzle are used together, and
Drizzle's tables run on other SQLites as well. So a part written for
Drizzle serves every SQLite it runs on, and a part written for a new
SQLite brings every library that runs on it.

- **Where the two come apart, they are two packages.** In JavaScript
  they do: `@mofu-sync/sqlocal` and `@mofu-sync/drizzle`.
- **Where they come as one, one package holds them.** Room is both.
  SQLiteData comes with GRDB and SeaORM with sqlx, and until someone
  uses GRDB or sqlx with something else, `MofuSQLiteData` and
  `mofu-seaorm` hold all three parts. The line between the parts is
  kept inside them, so that one can be cut out.
- **The server is not split this way yet.** `@mofu-sync/durable-objects`
  is the SQLite of a Durable Object and Drizzle's tables together
  ([Open questions](/docs/project/open-questions)).

## What a client does, and what it leaves

A client does a great deal inside and shows little outside. The app
starts it once, holds the sync actors it wants, and from then on reads
and writes its own tables through its own library.

| | What a client does |
| --- | --- |
| Setting up | makes Mofu's tables and triggers; checks the app's tables against the sync definition, and stops where they differ |
| The client | keeps the client id, the seq and the last batch sent, and stops where the server has applied a later one; on native platforms, the client marker ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)) |
| Recording | puts each local change in the outbox, as the column's representation says |
| Sending | keeps what is not confirmed, joins what joins without loss, sends it, and sends it again |
| Connecting | the socket, connecting again, waiting longer each time; whether the server takes its protocol and its contract |
| Receiving | writes confirmed changes, and shows the app its own pending changes over them |
| Partial sync | which partitions and ranges are held |
| A sync actor's life | staying connected while it is held, keeping its rows after, removing them from the device when told to, a reset |
| Telling the app | whether what is asked of is here, how it stands with each actor, and the outcome of every change that was not applied |
| Changing tables | runs a migration that rebuilds a synced table without recording what it writes |
| Presence and broadcast | sends what is to be relayed and gives the app what arrives, which is not sync and promises none of it ([Presence and broadcast](/docs/architecture/presence-and-broadcast)) |

How a value is resolved is not on the list: that is the server's alone
([Column strategies](/docs/architecture/conflicts#column-strategies)).

| Not a client's | Whose it is |
| --- | --- |
| Models, queries, a query builder | the data library the app chose |
| The app's schema and its migrations, and bringing in rows from before sync | the app, with that library |
| Signing in, and issuing tokens | the app and its auth. A client is given a function that returns a token, and depends on no auth library |
| What the app does about a change that was not applied | the app |
| What the screen holds | SwiftUI, React, Compose |
| Writing the sync definition out for each platform | the `mofu` command, before the app is built. A client reads the files |
| Turning a column of one representation into another | the app: a new column, and a migration of its own ([Non-goals](/docs/project/non-goals)) |
| Device backups | the platform and the app |
| Mending a database that is damaged | no one: it is outside what is promised |

The table of what a client does is by duty. The three parts above are
by what a client sits inside, and they meet like this:

| Duty | Where it lives |
| --- | --- |
| What sync means: the protocol, the outbox, recording, applying. The same in every language because the specification and its test vectors are, not because code is shared | the core |
| Fitting the platform: the SQLite connection, the socket, the client marker, coming to the front and going to the back, telling the screen | the part for the SQLite the app runs on, and the part for the library |
| What the app calls | the surface of both, and small |

## What a client's two parts must give

As the server must be of a certain shape
([What the server must be](/docs/architecture/server#what-the-server-must-be)),
so must what a client sits inside.

Of the SQLite the app runs on:

- **The app's own connection.** A way to run SQL and a transaction on the
  database the app writes through, so that what Mofu writes and what it
  records commit together.
- **A commit can be heard**, or Mofu's outbox watched, so that the sender
  wakes ([Noticing](/docs/architecture/device#noticing)).
- **Writes it did not make are seen.** A row Mofu writes shows on the
  screen, because whatever watches the database notices or can be told
  ([Noticing](/docs/architecture/device#noticing)).
- **One sender.** Where several processes or tabs have the database open,
  a way for one of them alone to send and receive.

Of the library the tables are declared in:

- **Tables the app declares.** Ordinary SQLite tables whose names, columns
  and key the app chooses, so that the server can hold the same table and
  the rules of [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to)
  can be kept.
- **Migrations the app runs.** One that removes or rebuilds a synced table
  runs inside a call of Mofu's
  ([When the app changes its tables](/docs/architecture/device#when-the-app-changes-its-tables)).

With no such library (rusqlite alone, say) the app names its tables and
columns to Mofu as text, and nothing is checked by a compiler.

SQLocal with Drizzle, SQLiteData, Room and SeaORM are taken to give all of it. What has yet to be
tried is in [Open questions](/docs/project/open-questions). Others, and
where each stands, are on
[Integrations](/docs/reference/integrations).

SwiftData and Core Data give neither part. They lay out the
SQLite file themselves: the framework names the tables and columns, and a
row's key is a number the store gives out, which two devices would give to
different rows. They hand the app no connection. And a row written beneath
them is not seen by the objects the app holds. So no client is planned for
either.

## Versions supported

Mofu is made for the current releases of the libraries it sits inside, not
for their past.

- **No effort is spent on old majors.** A client names the lowest version
  of its library it works with, and that is a recent one: SeaORM 2.0, Room
  3.0. The lowest for SQLiteData is set when that client is written.
- **The newest stable API is used**, where an older one would also have
  done.
- **What Mofu needs of SQLite is written down**: the lowest version, and
  each feature a client relies on, beside the client that relies on it.
  Not yet listed; so far the design asks for nothing beyond triggers.
- **The newest stable release is what is tested.** CI runs each client
  against it and nothing older. The lowest version a client names is a
  promise only as far as that; when an older release stops working, the
  lowest version is raised, not the code bent.

One repository holds all of it, so a change to the protocol changes every
language in one pull request:

```
website/         this site: the design and the protocol are its pages
vectors/         what every implementation is tested against
packages/        npm
crates/          Rust
swift/           Swift sources
kotlin/          Android
Package.swift    at the root, where Swift looks for it; points into swift/
mise.toml        tool versions, and tasks that run across the languages
```

- Each language is built with its own tool (pnpm, cargo, SwiftPM, Gradle)
  and works without mise. mise pins the versions and gives one name to
  "test everything".
- Each package has its own version and its own tag (`server-v1.2.3`). Tags
  that are a bare version (`1.2.3`) are the Swift package's, since SwiftPM
  reads those. What the packages share is the protocol's version.
- CI runs the languages whose folders changed, and all of them when
  the protocol's pages or `vectors/` did.
