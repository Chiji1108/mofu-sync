---
title: Packages
---

| Where | Name | Sits inside |
| --- | --- | --- |
| npm | `@mofu-sync/server` | Nothing: the server's core, independent of any host |
| npm | `@mofu-sync/durable-objects` | Durable Objects, with Drizzle tables; and, where an app has files or a stream, the R2 bucket or K2 stream it is given |
| npm | `@mofu-sync/definition` | Nothing: a sync definition as data, its encoding and its digest |
| npm | `@mofu-sync/cli` | The `mofu` command: `generate` writes the sync definition for every client, `check` runs the devices' migrations and compares ([Generating it](/docs/architecture/definition#generating-it)) |
| npm | `@mofu-sync/yjs` | Yjs: a column that holds a document and merges, on the server and in a JavaScript client |
| npm | `@mofu-sync/opfs` | The browser's own file system: where a JavaScript client stores the bytes of attachments. The native clients store them in a directory |
| npm | `@mofu-sync/d1` | D1: the reader that keeps the actors' rows as tables you can query across actors |
| npm | `@mofu-sync/client` | Nothing: the core of a JavaScript client |
| npm | `@mofu-sync/react` | React: hooks that hold what a screen shows |
| npm | `@mofu-sync/vue` | Vue: the same, as composables |
| npm | `@mofu-sync/svelte` | Svelte: the same, for Svelte 5 |
| npm | `@mofu-sync/solid` | Solid: the same, for Solid 2 |
| npm | `@mofu-sync/sqlocal` | SQLocal: SQLite in a browser |
| npm | `@mofu-sync/drizzle` | Drizzle: `synced()`, which declares next to a table how it is synced, and `define()`, which creates the sync definition of a schema |
| crates.io | `mofu-sync` | Nothing: the Rust client's core |
| crates.io | `mofu-seaorm` | SeaORM 2.0 and later, and its entities |
| Swift | `MofuSQLiteData`, from this repository | SQLiteData and its `@Table` |
| Maven | `dev.mofusync:mofu-room` | Room 3.0 and later (`androidx.room3`), and its `@Entity` |

`MofuSQLiteData` writes through the GRDB database that SQLiteData hands the
app, so internally it is GRDB. Its API is still SQLiteData's. A package for
apps that use GRDB alone can be split out of it when someone needs one.
`mofu-seaorm` relates to sqlx, which SeaORM is built on, in the same way.

Sync needs `@mofu-sync/durable-objects` on the server, and `@mofu-sync/drizzle` to declare what is synced.
`@mofu-sync/d1` is for an app that queries across its actors ([Downstream](/docs/architecture/downstream)).

There is no package for R2, K2 or sign-in. A bucket and a stream are bindings the app already has, and you pass them to
`mofu()` as they are. Who is asking is one string, which the app's Worker gets from whatever sign-in it uses and passes
to `routeSync` ([Sync actors and identities](/docs/architecture/concepts)): with Better Auth it is one line.

`@mofu-sync/react`, `@mofu-sync/vue`, `@mofu-sync/svelte` and `@mofu-sync/solid` are each a few lines on top of the
client, and provide the same three functions. SwiftUI and Compose need no package, because the platform's own ways to
start and end a task are all it takes: [SwiftUI](/docs/guides/swiftui), [Compose](/docs/guides/compose).

The four clients (`@mofu-sync/client` with `sqlocal` and `drizzle`,
`MofuSQLiteData`, `mofu-room`, `mofu-seaorm`) share one API: the same calls,
with the same names and the same meaning, written the way each language
writes them. All four are called asynchronously, as their libraries are.
Where a language cannot express something (Room has no typed way to point at
a column, so it takes a name), that client differs there and nowhere else.

## The proposed API

Code on these pages that carries a file name comes from
[the example app](/docs/build) in `examples/workspace`. The TypeScript code
is written against the packages themselves. The native clients are
declarations in `packages/api`, with nothing behind them. The names and
shapes are proposals until the first release. The declarations exist to find
out, before anything is built, what reads badly and what cannot be expressed.

| | Written against | Compiled |
| --- | --- | --- |
| The server | Drizzle 0.44 and the Workers types | Yes, including what the types must refuse |
| The browser app | SQLocal 0.18 and Drizzle 0.44, as three packages | Yes, including what the types must refuse |
| The desktop app | SeaORM 2.0 | Yes |
| The iPhone app | SQLiteData 1 | Yes |
| The Android app | Room 3.0, with the Android Gradle plugin 9.5 | Yes |

A check fails when a code block on the site is not in the example.

## Built

In `packages/`, with tests. None is published.

| Package | What is there |
| --- | --- |
| `definition` | A definition's encoding and digest, and whether one definition only adds to another; the messages of a socket as protobuf, written and read |
| `drizzle` | `synced`, `define`, the column strategies, and a device's `arrival` and `isPending` |
| `yjs` | The Yjs format |
| `cli` | `mofu generate`, `mofu check` and `mofu breaking` |
| `server` | The core: tables held whole, by the partition and by the page, rows that follow a row, values, counters and documents; catch-up, full resync, a difference sent in parts that all belong to one version, with its time limit and size budget, visibility, tombstones, column restarts; who may connect and write, asked again where the app says, and memberships; a check that corrects values; presence and broadcast; ending an actor; the event log and what `onChange` receives |
| `durable-objects` | `mofu()`, `SyncActor` and `routeSync` on top of the core: its storage, hibernating sockets, the alarm, and the app's own writes through Drizzle |
| `client` | `mofu()`: several definitions, and tables named as the app's schema names them; the app's migrations with Mofu's triggers off; the outbox, confirmed rows, catch-up, and differences that arrive in parts; `hold`, `status` and `connection`, partitions and pages; documents, presence and broadcast for every tab of a device; failed changes kept until the app has dealt with them, `pending`, and removing an actor from the device; a database of one identity |
| `react` | `useLive`, `useActor`, `usePartition` |
| `sqlocal` | `database` for SQLocal: among the tabs that share a database file, one tab keeps the connections for everything any of them holds, and the other tabs still write and see incoming changes. `migrations`, for an app with no way of its own to run Drizzle Kit's files |

### Trials

Also in `packages/`, with tests, but not yet part of what Mofu promises: their names and their shape may change, or
they may be removed. [The example app](/docs/build) uses all three.

| Trial | What is there |
| --- | --- |
| `copy`, declared with `drizzle` and carried out by `durable-objects` | Rows of one sync actor kept as rows of another's, where a column names it ([From one sync actor to another](/docs/architecture/actor-to-actor)) |
| `writers`, of `durable-objects` | Something that receives each change before `onChange` and writes tables of its own. The actor makes sure that only the server may write those tables |
| `derived` | Rows computed from other rows and kept as rows a device is sent: `aggregate`, `top` and `materialize`, with `check` and `rebuild` |

### Not there yet

When an app asks for a part of these that is missing, it is refused at startup, with a message that names the part.

- **On the server**: `attachments` are built, with the R2 that Miniflare runs. `downstream` and its reader, `@mofu-sync/d1`, are built. On Cloudflare each was run once, by one small workspace.
- **In the client**: `attachments` are built in the browser's client, with `@mofu-sync/opfs`; the native clients have none.

These are not refused, but are missing:

- **Keepalive.** No device sends `ping`, and no host answers it ([Staying connected](/docs/spec/keepalive)).
- **Drizzle's `casing` option**, on a device. A column is written under the name it has in SQLite.

How it is tested:

- **The model runs alongside the core, step by step.** The core receives what the model's actor receives, on real
  SQLite, and its messages go to the model's devices. The two must hold the same state after every step: in all 109
  [vectors](/docs/spec/test-vectors) (the client runs 104 of them: it skips the vectors in which a device releases older pages while keeping the newest, and those that relay a presence or a broadcast), and
  in random histories of three devices.
- **In workerd**, the runtime Cloudflare runs, the actor is stopped again and again while devices write, killed inside
  `changed`, put to sleep, including between two parts, and given a transaction of 50,000 rows. The alarm closes a
  device that stops asking for parts. Nothing was applied twice or lost. Someone is removed while connected, while the
  actor sleeps, just before it stops, and in a transaction that fails.
- **The example app runs in a browser**, on these packages with nothing substituted for them: its own screens, queries
  and checks, with several devices side by side, driven through its buttons and inputs. It covers unread messages,
  gaps, reactions, messages that wait, are edited or are refused, who is typing, a finished task cheered and shown on a
  person's own list, notes two people write at once, signing out with several tabs open, and a picture sent with a
  message and read by another device from the R2 that Miniflare runs. In these tests the signed-in user is given in the
  URL: many people share one browser, which a cookie cannot express.
- **The example's own Worker is run from sign-up to a file**, in workerd with the D1 and R2 that Miniflare runs: two
  people sign up with Better Auth, one creates a workspace and invites the other, a task assigned to the invitee
  reaches his own actor, a 9 MiB file goes to the bucket in parts and he reads it, and once removed he is no longer
  let in. The devices there are the client on Node's SQLite with a token, and no screen: no test covers the page where
  a person signs in. What the actors deliver goes to `server/local.ts`, which stores nothing, because there is no K2
  stream on a local machine.
- **An app that had no sync gains it** in a browser, with databases from before ([what was tried](/docs/guides/existing-data#what-was-tried)), in the same way.
- **The client runs alongside the model too**, on real SQLite: after every step its outbox, its confirmed rows, what
  the app sees, what it sends and what it tells the app must match the model's. It is then run against the core, with
  both sides writing between the parts of a difference while partitions are held, paged back and released, and over
  real sockets against the actor in workerd, which is killed as they write.
- **What several tabs hold** is tested in random histories: up to three tabs of one database are opened, closed and
  killed, and they hold, load, let go and remove the actor from the device, with and without a network and access,
  over days. 12,000 of them passed.
- **In headless Chrome**, the client runs on SQLocal: two devices, two tabs of one file, a room one tab holds and the
  other loads, an actor removed from the device by the tab that is not connected, a tab killed without warning, and a
  first view of 20,000 rows that is written to while it loads.
- **On Cloudflare itself** the actor was run briefly, with up to 20 new devices at once ([what was seen](/docs/project/catch-up-compared#on-cloudflare)), and the example app once, by hand, with one workspace and one person: sign-in, sync, files, the stream and both searches ([what it cost](/docs/architecture/cost#measured)).

## The three parts of a client

A client is a core plus two parts that fit it to the app.

| Part | What it is | Examples |
| --- | --- | --- |
| The core | The protocol, the outbox, and the single rule for applying a change. One for each language | `@mofu-sync/client`, `mofu-sync` |
| For the SQLite the app runs on | The connection, and whatever watches it | SQLocal, expo-sqlite, GRDB, sqlx |
| For the library the tables are declared in | The tables' names, columns and keys, in the library's own types | Drizzle, SQLiteData, SeaORM |

The two parts do not compete: SQLocal and Drizzle are used together, and
Drizzle's tables run on other SQLites as well. So a part written for
Drizzle works with every SQLite Drizzle runs on, and a part written for a
new SQLite supports every library that runs on it.

- **Where the two are separate, they are two packages.** In JavaScript
  they are: `@mofu-sync/sqlocal` and `@mofu-sync/drizzle`.
- **Where they come as one, one package holds them.** Room is both.
  SQLiteData comes with GRDB and SeaORM with sqlx, and until someone
  uses GRDB or sqlx with something else, `MofuSQLiteData` and
  `mofu-seaorm` hold all three parts. The boundary between the parts is
  kept inside them, so that one can be split out.
- **The server is not split this way yet.** `@mofu-sync/durable-objects`
  is the SQLite of a Durable Object and Drizzle's tables together
  ([Open questions](/docs/project/open-questions)).

## What a client does, and what it leaves

A client does a lot internally and exposes little. The app starts it once,
holds the sync actors it wants, and from then on reads and writes its own
tables through its own library.

| Area | What a client does |
| --- | --- |
| Setting up | Creates Mofu's tables and triggers; checks the app's tables against the sync definition, and stops if they differ |
| The client | Keeps the client id, the seq and the last batch sent, and stops if the server has applied a later one; on native platforms, the client marker ([A database that came from elsewhere](/docs/architecture/device#a-database-that-came-from-elsewhere)) |
| Recording | Puts each local change in the outbox, according to the column's representation |
| Sending | Keeps what is not confirmed, joins what can be joined without loss, sends it, and sends it again |
| Connecting | The socket, reconnecting, and waiting longer each time; whether the server accepts its protocol and its contract |
| Receiving | Writes confirmed changes, and shows the app its own pending changes on top of them |
| Partial sync | Which partitions and ranges are held |
| A sync actor's life | Staying connected while it is held, keeping its rows afterwards, removing them from the device when told to, a reset |
| Telling the app | Whether the requested data is here, the state of the connection to each actor, and the outcome of every change that was not applied |
| Changing tables | Runs a migration that rebuilds a synced table without recording what it writes |
| Presence and broadcast | Sends what is to be relayed and gives the app what arrives. This is not sync, and none of it is guaranteed ([Presence and broadcast](/docs/architecture/presence-and-broadcast)) |

How a value is resolved is not on the list: only the server does that
([Column strategies](/docs/architecture/conflicts#column-strategies)).

| Not a client's job | Whose it is |
| --- | --- |
| Models, queries, a query builder | The data library the app chose |
| The app's schema and its migrations, and importing rows from before sync | The app, with that library |
| Signing in, and issuing tokens | The app and its auth. A client takes a function that returns a token, and depends on no auth library |
| What the app does about a change that was not applied | The app |
| What the screen holds | SwiftUI, React, Compose |
| Writing the sync definition out for each platform | The `mofu` command, before the app is built. A client reads the files |
| Converting a column from one representation to another | The app: a new column, and a migration of its own ([Non-goals](/docs/project/non-goals)) |
| Device backups | The platform and the app |
| Repairing a damaged database | No one: it is outside what is promised |

The table of what a client does is organized by duty. The three parts above
are organized by what a client sits inside. They meet like this:

| Duty | Where it lives |
| --- | --- |
| What sync means: the protocol, the outbox, recording, applying. It is the same in every language because the specification and its test vectors are, not because code is shared | The core |
| Fitting the platform: the SQLite connection, the socket, the client marker, moving to the foreground and to the background, notifying the screen | The part for the SQLite the app runs on, and the part for the library |
| What the app calls | The surface of both, which is small |

## What a client's two parts must give

Just as the server must have a certain shape
([What the server must be](/docs/architecture/server#what-the-server-must-be)),
so must whatever a client sits inside.

From the SQLite the app runs on:

- **The app's own connection.** A way to run SQL and a transaction on the
  database the app writes through, so that what Mofu writes and what it
  records commit together.
- **A commit can be heard**, or Mofu's outbox can be watched, so that the
  sender wakes ([Noticing](/docs/architecture/device#noticing)).
- **Writes it did not make are seen.** A row Mofu writes shows up on the
  screen, because whatever watches the database notices it or can be told
  ([Noticing](/docs/architecture/device#noticing)).
- **One sender.** Where several processes or tabs have the database open,
  a way for only one of them to send and receive.

From the library the tables are declared in:

- **Tables the app declares.** Ordinary SQLite tables whose names, columns
  and key the app chooses, so that the server can hold the same table and
  the rules of [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to)
  can be kept.
- **Migrations the app runs.** A migration that removes or rebuilds a
  synced table runs inside a call to Mofu
  ([When the app changes its tables](/docs/architecture/device#when-the-app-changes-its-tables)).

Without such a library (rusqlite alone, for example), the app gives its
tables and columns to Mofu as text, and the compiler checks nothing.

SQLocal with Drizzle, SQLiteData, Room and SeaORM are assumed to provide all
of it. What has yet to be tried is in
[Open questions](/docs/project/open-questions). Other libraries, and where
each stands, are on [Integrations](/docs/reference/integrations).

SwiftData and Core Data provide neither part. They lay out the SQLite file
themselves: the framework names the tables and columns, and a row's key is
a number the store assigns, which two devices would assign to different
rows. They give the app no connection. And the objects the app holds do not
see a row written beneath them. So no client is planned for either.

## Supported versions

Mofu targets the current releases of the libraries it sits inside, not
their older ones.

- **No effort goes into old majors.** A client states the lowest version
  of its library it works with, and that is a recent one: SeaORM 2.0, Room
  3.0. The lowest for SQLiteData is set when that client is written.
- **Mofu uses the newest stable API**, even where an older one would also
  have worked.
- **What Mofu needs from SQLite is written down**: the lowest version, and
  each feature a client relies on, next to the client that relies on it.
  Not listed yet; so far the design needs nothing beyond triggers.
- **The newest stable release is what is tested.** CI runs each client
  against it and nothing older. The lowest version a client states is a
  promise only to that extent. When an older release stops working, the
  lowest version is raised; the code is not bent to fit.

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
  and works without mise. mise pins the versions and gives "test
  everything" one name.
- Each package has its own version and its own tag (`server-v1.2.3`). Tags
  that are a bare version (`1.2.3`) belong to the Swift package, because
  SwiftPM reads those. What the packages share is the protocol's version.
- CI runs the languages whose folders changed, and all of them when the
  protocol's pages or `vectors/` changed.
