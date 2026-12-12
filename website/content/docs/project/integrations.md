---
title: Integrations
---

What Mofu sits inside, or could. This is a list of where things stand, not
of what is promised: only what is marked *designed* is on the
[roadmap](/docs/project/roadmap).

| Mark | Means |
| --- | --- |
| **Designed** | Its API is written down ([The proposed API](/docs/architecture/packages#the-proposed-api)) and it is on the roadmap. Nothing is built yet |
| **Looked into** | Read against what Mofu needs, with the answer written here. Not planned |
| **Named** | Someone may want it. Nothing has been read |

Looking into more than will be built has a use of its own: a client's API
that only fits one library is found out before it is fixed. So the scope
of what is built stays narrow, and what the design is held against is
wide.

## Data libraries, on the device

A client sits inside a library the app already uses, and needs five
things of it ([What a data library must be](/docs/architecture/packages#what-a-data-library-must-be)):
tables the app declares, the app's own connection, writes it did not make
are seen, a commit can be heard, and migrations the app runs. Looking
into a library is answering those five.

| Language | Library | Mark | |
| --- | --- | --- | --- |
| TypeScript | SQLocal, with Drizzle | Designed | `@mofu-sync/sqlocal`, built first. What is not yet known of it is in [Open questions](/docs/project/open-questions) |
| TypeScript | expo-sqlite | Named | The way in for React Native |
| TypeScript | better-sqlite3 | Named | First to ask: is it a device that writes offline, or a server |
| Swift | SQLiteData | Designed | `MofuSQLiteData` |
| Swift | GRDB alone | Named | `MofuSQLiteData` writes through GRDB, so most of a client is there already |
| Swift | SwiftData, Core Data | Looked into | No: they give neither declared tables, nor a connection, nor notice of a write made beneath them ([Packages](/docs/architecture/packages#what-a-data-library-must-be)) |
| Kotlin | Room | Designed | `mofu-room`. Whether triggers may be made on Room's tables is to be tried |
| Kotlin | SQLDelight | Named | The way in for Kotlin Multiplatform |
| Rust | SeaORM | Designed | `mofu-seaorm` |
| Rust | sqlx alone, rusqlite | Named | SeaORM sits on sqlx, as SQLiteData does on GRDB |
| Dart | Drift | Named | The way in for Flutter |
| C# | EF Core, Microsoft.Data.Sqlite | Named | |
| Python | SQLAlchemy, sqlite3 | Named | As for better-sqlite3 |
| Go | sqlc, database/sql | Named | As for better-sqlite3 |

A driver with no library on top (rusqlite, Microsoft.Data.Sqlite,
sqlite3, database/sql) has no tables the app declares in code and nothing
that notices a write. A client for one would take the tables as names and
leave the screen to the app. Whether that is still Mofu is not decided.

## On the server

| For | Sits inside | Mark | |
| --- | --- | --- | --- |
| The sync actor | Durable Objects, with Drizzle | Designed | `@mofu-sync/durable-objects` |
| The sync actor | Another host of actors (Rivet Actors) | Named | If it can give what the server uses ([On the server](/docs/architecture/server)) |
| Who is asking | Better Auth | Designed | `@mofu-sync/better-auth` |
| Who is asking | Clerk, Auth0 | Named | Mofu takes an opaque identity from any sign-in; a package is only the wiring |
| The control plane | D1 | Designed | `@mofu-sync/d1` ([The control plane](/docs/architecture/control-plane)) |
| Copies to start over from | R2 | Designed | `@mofu-sync/r2` ([Downstream](/docs/architecture/downstream)) |
| The actors' changes, as a stream | K2 | Designed | `@mofu-sync/k2` |
| Tables to query across actors | D1 | Designed | `@mofu-sync/d1` |
| Every change kept | Basin | Designed | `@mofu-sync/basin` |

Workflows and Queues are not here: they are things the app or Mofu might
use, not things Mofu sits inside.

## What the screen is given

Reading is the library's. SwiftUI has `@FetchAll`, Compose has Room's
`Flow`, React has SQLocal's `useReactiveQuery`, and a row Mofu writes
reaches them as any write does. So there is no Mofu for a UI framework to
read rows through.

What only Mofu knows is small, and each client gives it in the way its
language observes things:

- whether a sync actor is offline, syncing or synced, refused, or needs
  the app updated;
- a change that did not hold, and why;
- how much of a partition is held, so that a list knows whether there is
  more to ask for.

| Where | How it is given | Mark |
| --- | --- | --- |
| Any JavaScript | A function to subscribe with | Designed, in `@mofu-sync/sqlocal` |
| Swift | `AsyncStream` | Designed, in `MofuSQLiteData` |
| Kotlin | `Flow` and `StateFlow` | Designed, in `mofu-room` |
| Rust | Channels (`watch`, `broadcast`) | Designed, in `mofu-seaorm` |
| React, Solid, Vue, Svelte | A hook, a signal, a composable, a store over the function above | Named |
| SwiftUI | An `@Observable` over the stream | Named |
| Jetpack Compose | Nothing more: a `StateFlow` is collected as state | Named |
| Flutter, WinUI 3 | With a client for Drift or EF Core, if there is one | Named |

These are a few lines each over what the client already gives. Whether
they are packages, or a page of examples, is decided when the first is
wanted.
