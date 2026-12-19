---
title: Integrations
---

What Mofu sits inside, or could. This is a list of where things stand, not
of what is promised: only what is marked *planned* is on the
[roadmap](/docs/project/roadmap).

| Mark | Means |
| --- | --- |
| **Planned** | Its API is written down ([The proposed API](/docs/reference/packages#the-proposed-api)) and it is on the roadmap. Nothing is built yet |
| **Exploring** | Being read against what Mofu needs. Nothing is marked so today |
| **Community** | Not planned here. One made by someone else is welcome, once the line it is built against stands still |
| **Not possible** | Read against what Mofu needs, and it does not give it |

A part marked *community* is built against the line between a client's
core and its two parts
([The three parts of a client](/docs/reference/packages#the-three-parts-of-a-client)).
That line is a proposal until the first client is built and will move
before then, so nothing is asked for yet. What the list is for now is to
hear what is wanted, and to hold the design against more than the
libraries it is built for first. Nothing marked *community* has been
read: the last column is where to begin, not a finding.

## SQLite, where the app runs

The first of a client's two parts: the connection, hearing a commit, and
what watches the database
([What a client's two parts must give](/docs/reference/packages#what-a-clients-two-parts-must-give)).

| Where | SQLite | Mark | |
| --- | --- | --- | --- |
| A browser | SQLocal | Planned | `@mofu-sync/sqlocal`, built first. What is not yet known of it is in [Open questions](/docs/project/open-questions) |
| React Native | expo-sqlite | Community | Drizzle runs on it, so `@mofu-sync/drizzle` would serve |
| Node, Bun | better-sqlite3 | Community | First to ask: is it a device that writes offline, or a server |
| Apple | GRDB | Planned, inside `MofuSQLiteData` | Cut out as a part of its own when someone uses GRDB without SQLiteData |
| Android | Room's driver (`androidx.sqlite`) | Planned, inside `mofu-room` | Whether triggers may be made on Room's tables is to be tried |
| Rust | sqlx | Planned, inside `mofu-seaorm` | Cut out as for GRDB |
| Rust | rusqlite | Community | |
| .NET | Microsoft.Data.Sqlite | Community | |
| Python | sqlite3 | Community | As for better-sqlite3 |
| Go | database/sql | Community | As for better-sqlite3 |

## The library the tables are declared in

The second part: the tables' names, columns and keys, in the library's
own types. An app with no such library names them to Mofu as text.

| Language | Library | Mark | |
| --- | --- | --- | --- |
| TypeScript | Drizzle | Planned | `@mofu-sync/drizzle`, for any SQLite Drizzle runs on |
| Swift | SQLiteData | Planned | `MofuSQLiteData` |
| Swift | SwiftData, Core Data | Not possible | They give neither declared tables, nor a connection, nor notice of a write made beneath them ([Packages](/docs/reference/packages#what-a-clients-two-parts-must-give)) |
| Kotlin | Room | Planned | `mofu-room` |
| Kotlin | SQLDelight | Community | The way in for Kotlin Multiplatform |
| Rust | SeaORM | Planned | `mofu-seaorm` |
| Dart | Drift | Community | The way in for Flutter. It needs a core in Dart first |
| C# | EF Core | Community | It needs a core in C# first |
| Python | SQLAlchemy | Community | As for better-sqlite3 |
| Go | sqlc | Community | As for better-sqlite3 |

A language with no core (Dart, C#, Python, Go) needs one before either
part: the protocol and the rule for applying a change, checked against
the [test vectors](/docs/spec/test-vectors). That is most of a client.

## Columns that merge

A column whose changes merge instead of conflicting needs two functions
of a library, and needs them in every language the app has a client in
([Columns that merge](/docs/architecture/conflicts#columns-that-merge)).

| Format | Mark | |
| --- | --- | --- |
| Yjs | Planned, for the server and JavaScript | `@mofu-sync/yjs`. Its awareness (cursors) can ride on a presence. In Swift, Kotlin and Rust it would rest on yrs and its bindings, which have not been read |
| Automerge | Community | One core in Rust with bindings for JavaScript, Swift and Java, as remembered and not read. It keeps a document's whole history, so the column grows more |

## On the server

| For | Sits inside | Mark | |
| --- | --- | --- | --- |
| The sync actor | Durable Objects, with Drizzle | Planned | `@mofu-sync/durable-objects` |
| The sync actor | Another host of actors (Rivet Actors) | Community | If it can give what the server uses ([On the server](/docs/architecture/server)) |
| Who is asking | Any sign-in: Better Auth, Clerk, Auth0 | No package needed | The app's Worker gives `routeSync` one string. The example does it with Better Auth |
| Files | R2 | Planned | In `@mofu-sync/durable-objects`, which is given the bucket ([Attachments](/docs/architecture/attachments)) |
| The actors' rows, as a stream | K2 | Planned | In `@mofu-sync/durable-objects`, which is given the stream ([Downstream](/docs/architecture/downstream)) |
| The same | Queues, Kafka | Community | What is told may come twice and in any order, so little is asked of a stream |
| Tables to query across actors | D1 | Planned | `@mofu-sync/d1` |
| The same | Postgres | Community | The rule a record is written by is a few conditions on versions |
| Search by meaning | Vectorize and Workers AI | The app's own code | Shown in [the example](/docs/build/search-by-meaning) |
| A copy to start from; a history of every change | R2; Basin | After version 1 | [Roadmap](/docs/project/roadmap) |

Workflows and Queues are not here: they are things the app or Mofu might
use, not things Mofu sits inside.

## What the screen is given

Reading is the library's. SwiftUI has `@FetchAll`, Compose has Room's
`Flow`, React has SQLocal's `useReactiveQuery`, and a row Mofu writes
reaches them as any write does. So there is no Mofu for a UI framework to
read rows through.

What only Mofu knows is small, and each core gives it in the way its
language observes things:

- who else is connected and what each says of itself, and what is
  broadcast ([Presence and broadcast](/docs/architecture/presence-and-broadcast));
- whether what a screen shows is here, is coming or cannot come now (`status`);
- how the device stands with a sync actor: offline, syncing, synced, not let in, or in need of
  an update (`connection`);
- a change that was not applied, and why;
- how much of a partition is held, so that a list knows whether there is
  more to ask for.

| Where | How it is given | Mark |
| --- | --- | --- |
| Any JavaScript | `Live`: what it is now, and a function to subscribe with | Planned, in `@mofu-sync/client` |
| Swift | `Live`: observed by a view, and an `AsyncSequence` | Planned, in `MofuSQLiteData` |
| Kotlin | `Flow` and `StateFlow` | Planned, in `mofu-room` |
| Rust | Channels (`watch`, `broadcast`) | Planned, in `mofu-seaorm` |
| React | `useLive`, `useActor`, `usePartition`, as hooks | Built, as `@mofu-sync/react` |
| Vue | The same, as composables that give refs | Built, as `@mofu-sync/vue`, for Vue 3.5 |
| Svelte | The same, read as `.current` or as properties | Built, as `@mofu-sync/svelte`, for Svelte 5 |
| Solid | The same, as accessors | Built, as `@mofu-sync/solid`, for Solid 2 |
| SwiftUI | Nothing more: `.task` holds, and a view observes `current` | [A guide](/docs/guides/swiftui) |
| Jetpack Compose | Nothing more: `LaunchedEffect` holds, and a `StateFlow` is collected as state | [A guide](/docs/guides/compose) |

Beside that, a screen holds what it shows for as long as it is there. In React that takes an effect that is easily written wrong, so it is
a package. In SwiftUI and Compose the platform has it in one line, so it is a page. None of them reads rows.
