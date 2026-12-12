---
title: Packages
---

| Where | Name | Sits inside |
| --- | --- | --- |
| npm | `@mofu-sync/server` | nothing: the server's core, apart from any host |
| npm | `@mofu-sync/durable-objects` | Durable Objects, with Drizzle tables |
| npm | `@mofu-sync/check` | CI: the check of [Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check) |
| npm | `@mofu-sync/better-auth` | Better Auth: its session becomes the identity |
| npm | `@mofu-sync/r2` | R2: copies of an actor to start over from ([Downstream](/docs/architecture/downstream)) |
| npm | `@mofu-sync/k2` | K2: the actors' changes, for anything outside them to follow |
| npm | `@mofu-sync/d1` | D1: [the control plane](/docs/architecture/control-plane), and tables to query across sync actors |
| npm | `@mofu-sync/basin` | Basin: every change kept |
| npm | `@mofu-sync/sqlocal` | SQLocal in a browser, with Drizzle tables |
| crates.io | `mofu-sync` | nothing: the Rust client's core |
| crates.io | `mofu-seaorm` | SeaORM 2.0 and later, and its entities |
| Swift | `MofuSQLiteData`, from this repository | SQLiteData and its `@Table` |
| Maven | `dev.mofusync:mofu-room` | Room 3.0 and later (`androidx.room3`), and its `@Entity` |

`MofuSQLiteData` writes through the GRDB database that SQLiteData hands the
app, so its insides are GRDB. Its API is SQLiteData's all the same. A package
for apps that use GRDB alone can be cut out of it when someone needs one.
`mofu-seaorm` stands the same way to sqlx, which SeaORM sits on.

Sync needs `@mofu-sync/server`, `@mofu-sync/durable-objects` and
`@mofu-sync/d1`: the actors, and
[the control plane](/docs/architecture/control-plane) beside them. `@mofu-sync/r2`, `k2`, `d1` and `basin` are layers on the change
log, each optional
([Downstream](/docs/architecture/downstream)).

`@mofu-sync/better-auth` is optional and uses only what any app can use.
Mofu still takes an opaque identity from whatever sign-in the app has
([Sync actors and identities](/docs/architecture/concepts)); this package is the wiring for one common choice. It turns a
Better Auth session into the identity before a request reaches a sync
actor, gives a device a way to open its WebSocket as that session, and
turns an identity away when Better Auth says the session or membership has
ended. Packages for other sign-ins can stand beside it.

The four clients (`@mofu-sync/sqlocal`, `MofuSQLiteData`, `mofu-room`,
`mofu-seaorm`) have one API: the same calls, with the same names and the
same meaning, written the way each language writes them. All four are
called asynchronously, as
their libraries are. Where a language cannot say something (Room has no
typed way to point at a column, so it takes a name), that client differs
there and nowhere else.

## The proposed API

Code on these pages that carries a file's name is taken from
[the example app](/docs/architecture/example) in `examples/workspace`,
and is written there against the API as declarations in `packages/api`:
nothing behind the declarations is built. The names and shapes are
proposals until the first release; what they are for is to find, before
anything is built, what reads badly and what cannot be said.

| | Written against | Compiled |
| --- | --- | --- |
| The server | Drizzle 0.44 and the Workers types | yes, with what the types must refuse |
| The browser app | SQLocal 0.18 and Drizzle 0.44 | yes, with what the types must refuse |
| The desktop app | SeaORM 2.0 | yes |
| The iPhone app | SQLiteData 1 | yes |
| The Android app | Room 3.0 | no: written from Room's documentation |

A check fails when a block on the site is not in the example.

## What a data library must be

As the server must be of a certain shape
([What the server must be](/docs/architecture/server#what-the-server-must-be)),
so must the library a client sits inside. Mofu needs five things of it:

- **Tables the app declares.** Ordinary SQLite tables whose names, columns
  and key the app chooses, so that the server can hold the same table and
  the rules of [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to)
  can be kept.
- **The app's own connection.** A way to run SQL and a transaction on the
  database the app writes through, so that what Mofu writes and what it
  records commit together.
- **Writes it did not make are seen.** A row Mofu writes shows on the
  screen, because the library notices or can be told
  ([Noticing](/docs/architecture/device#noticing)).
- **A commit can be heard**, or Mofu's log watched, so that the sender
  wakes ([Noticing](/docs/architecture/device#noticing)).
- **Migrations the app runs.** One that removes or rebuilds a synced table
  runs inside a call of Mofu's
  ([When the app changes its tables](/docs/architecture/device#when-the-app-changes-its-tables)).

SQLocal, SQLiteData, Room and SeaORM are taken to give all five. What has yet to be
tried is in [Open questions](/docs/project/open-questions). Other
libraries, and how far each has been looked into, are on
[Integrations](/docs/project/integrations).

SwiftData and Core Data do not give the first three. They lay out the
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
