---
title: Packages
---

| Where | Name | Sits inside |
| --- | --- | --- |
| npm | `@mofu-sync/server` | nothing: the server's core, apart from any host |
| npm | `@mofu-sync/cloudflare` | Durable Objects, with Drizzle tables |
| npm | `@mofu-sync/check` | CI: the check of [Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check) |
| npm | `@mofu-sync/better-auth` | Better Auth: its session becomes the identity |
| crates.io | `mofu-sync` | nothing: the Rust client's core |
| crates.io | `mofu-seaorm` | SeaORM 2.0 and later, and its entities |
| Swift | `MofuSQLiteData`, from this repository | SQLiteData and its `@Table` |
| Maven | `dev.mofusync:mofu-room` | Room 3.0 and later (`androidx.room3`), and its `@Entity` |

`MofuSQLiteData` writes through the GRDB database that SQLiteData hands the
app, so its insides are GRDB. Its API is SQLiteData's all the same. A package
for apps that use GRDB alone can be cut out of it when someone needs one.
`mofu-seaorm` stands the same way to sqlx, which SeaORM sits on.

`@mofu-sync/better-auth` is optional and uses only what any app can use.
Mofu still takes an opaque identity from whatever sign-in the app has
([Sync actors and identities](/docs/architecture/concepts)); this package is the wiring for one common choice. It turns a
Better Auth session into the identity before a request reaches a sync
actor, gives a device a way to open its WebSocket as that session, and
turns an identity away when Better Auth says the session or membership has
ended. Packages for other sign-ins can stand beside it.

The three clients (`mofu-seaorm`, `MofuSQLiteData`, `mofu-room`) have one
API: the same calls, with the same names and the same meaning, written the
way each language writes them. All three are called asynchronously, as
their libraries are. Where a language cannot say something (Room has no
typed way to point at a column, so it takes a name), that client differs
there and nowhere else.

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
