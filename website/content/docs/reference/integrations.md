---
title: Integrations
---

The things Mofu sits inside, or could. This list shows where things stand,
not what is promised. Items marked *built* exist in the repository and are
tested, though nothing is released. Items marked *planned* are on the
[roadmap](/docs/project/roadmap).

| Status | Meaning |
| --- | --- |
| **Built** | Implemented and tested in the repository ([Packages](/docs/reference/packages) says how). Not released |
| **Planned** | Its API is written down ([The proposed API](/docs/reference/packages#the-proposed-api)) and it is on the roadmap. It is not built yet |
| **Exploring** | Being evaluated against what Mofu needs. Nothing has this status today |
| **Community** | Not planned here. One built by someone else is welcome, once the boundary it is built against is stable |
| **Not possible** | Evaluated against what Mofu needs, and it does not provide it |

A part marked *community* is built against the boundary between a client's
core and its two parts
([The three parts of a client](/docs/reference/packages#the-three-parts-of-a-client)).
That boundary has one implementation so far, the browser client, and it can
still move before a release, so nothing is being asked for yet. For now the list
exists to learn what people want, and to test the design against more
than the libraries it is built for first. Nothing marked *community* has
been evaluated: the last column is a starting point, not a finding.

## The SQLite the app runs on

The first of a client's two parts: the connection, a way to hear a commit,
and whatever watches the database
([What a client's two parts must give](/docs/reference/packages#what-a-clients-two-parts-must-give)).

| Platform | SQLite | Status | Notes |
| --- | --- | --- | --- |
| A browser | SQLocal | Built | `@mofu-sync/sqlocal`. What is not yet known about it is in [Open questions](/docs/project/open-questions) |
| React Native | expo-sqlite | Community | Drizzle runs on it, so `@mofu-sync/drizzle` would work |
| Node, Bun | better-sqlite3 | Community | The first question: is it a device that writes offline, or a server |
| Apple | GRDB | Planned, inside `MofuSQLiteData` | Split out as its own part when someone uses GRDB without SQLiteData |
| Android | Room's driver (`androidx.sqlite`) | Planned, inside `mofu-room` | Whether triggers can be created on Room's tables has yet to be tried |
| Rust | sqlx | Planned, inside `mofu-seaorm` | Split out as for GRDB |
| Rust | rusqlite | Community | |
| .NET | Microsoft.Data.Sqlite | Community | |
| Python | sqlite3 | Community | As for better-sqlite3 |
| Go | database/sql | Community | As for better-sqlite3 |

## The library the tables are declared in

The second part: the tables' names, columns and keys, in the library's
own types. An app without such a library gives them to Mofu as text.

| Language | Library | Status | Notes |
| --- | --- | --- | --- |
| TypeScript | Drizzle | Built | `@mofu-sync/drizzle`, for any SQLite that Drizzle runs on. In a browser it was run on SQLocal |
| Swift | SQLiteData | Planned | `MofuSQLiteData` |
| Swift | SwiftData, Core Data | Not possible | They provide neither declared tables, nor a connection, nor notification of a write made beneath them ([Packages](/docs/reference/packages#what-a-clients-two-parts-must-give)) |
| Kotlin | Room | Planned | `mofu-room` |
| Kotlin | SQLDelight | Community | The route to Kotlin Multiplatform |
| Rust | SeaORM | Planned | `mofu-seaorm` |
| Dart | Drift | Community | The route to Flutter. It needs a core in Dart first |
| C# | EF Core | Community | It needs a core in C# first |
| Python | SQLAlchemy | Community | As for better-sqlite3 |
| Go | sqlc | Community | As for better-sqlite3 |

A language with no core (Dart, C#, Python, Go) needs one before either
part: the protocol and the rule for applying a change, checked against
the [test vectors](/docs/spec/test-vectors). That is most of a client.

## Columns that merge

A column whose changes merge instead of conflicting needs two functions
from a library, and needs them in every language the app has a client in
([Columns that merge](/docs/architecture/conflicts#columns-that-merge)).

| Format | Status | Notes |
| --- | --- | --- |
| Yjs | Built, for the server and JavaScript | `@mofu-sync/yjs`. Its awareness (cursors) can be carried by a presence. In Swift, Kotlin and Rust it would build on yrs and its bindings, which have not been evaluated |
| Automerge | Community | One core in Rust with bindings for JavaScript, Swift and Java. This is from memory and has not been verified. It keeps a document's whole history, so the column grows more |

## On the server

| For | Sits inside | Status | Notes |
| --- | --- | --- | --- |
| The sync actor | Durable Objects, with Drizzle | Built | `@mofu-sync/durable-objects` |
| The sync actor | Another host of actors (Rivet Actors) | Community | If it can provide what the server uses ([On the server](/docs/architecture/server)) |
| Who is asking | Any sign-in: Better Auth, Clerk, Auth0 | No package needed | The app's Worker passes `routeSync` one string. The example does it with Better Auth |
| Files | R2 | Built | In `@mofu-sync/durable-objects`, which takes the bucket ([Attachments](/docs/architecture/attachments)) |
| The actors' rows, as a stream | K2 | Built | In `@mofu-sync/durable-objects`, which takes the stream ([Downstream](/docs/architecture/downstream)) |
| The same | Queues, Kafka | Community | What is delivered may arrive twice and in any order, so little is required of a stream |
| Tables to query across actors | D1 | Built | `@mofu-sync/d1` |
| The same | Postgres | Community | The rule for writing a record is a few conditions on versions |
| Search by meaning | Vectorize and Workers AI | The app's own code | Shown in [the example](/docs/build/search-by-meaning) |
| A copy to start from; a history of every change | R2; Basin | After version 1 | [Roadmap](/docs/project/roadmap) |

Workflows and Queues are not listed here: the app or Mofu might use them,
but Mofu does not sit inside them.

## What the UI gets

Reading rows is the library's job. SwiftUI has `@FetchAll`, Compose has
Room's `Flow`, React has SQLocal's `useReactiveQuery`, and a row Mofu
writes reaches them like any other write. So Mofu has no layer for a UI
framework to read rows through.

What only Mofu knows is small, and each core exposes it the way its
language observes things:

- who else is connected and what each says about themselves, and what is
  broadcast ([Presence and broadcast](/docs/architecture/presence-and-broadcast));
- whether what a screen shows is here, is on its way or cannot arrive now (`status`);
- the state of the device's connection to a sync actor: offline, syncing, synced, not let in, or in need of
  an update (`connection`);
- a change that was not applied, and why;
- how much of a partition is held, so that a list knows whether there is
  more to load.

| Where | How it is exposed | Status |
| --- | --- | --- |
| Any JavaScript | `Live`: the current value, and a function to subscribe with | Built, in `@mofu-sync/client` |
| Swift | `Live`: observed by a view, and an `AsyncSequence` | Planned, in `MofuSQLiteData` |
| Kotlin | `Flow` and `StateFlow` | Planned, in `mofu-room` |
| Rust | Channels (`watch`, `broadcast`) | Planned, in `mofu-seaorm` |
| React | `useLive`, `useActor`, `usePartition`, as hooks | Built, as `@mofu-sync/react` |
| Vue | The same, as composables that return refs | Built, as `@mofu-sync/vue`, for Vue 3.5 |
| Svelte | The same, read as `.current` or as properties | Built, as `@mofu-sync/svelte`, for Svelte 5 |
| Solid | The same, as accessors | Built, as `@mofu-sync/solid`, for Solid 2 |
| SwiftUI | Nothing more: `.task` holds, and a view observes `current` | [A guide](/docs/guides/swiftui) |
| Jetpack Compose | Nothing more: `LaunchedEffect` holds, and a `StateFlow` is collected as state | [A guide](/docs/guides/compose) |

Beyond that, a screen holds what it shows for as long as it is on screen. In React that takes an effect that is easy to
get wrong, so it is a package. In SwiftUI and Compose the platform does it in one line, so it is a guide. None of them
reads rows.
