---
title: Roadmap
---

1. The protocol and its vectors ([the protocol](/docs/spec), [Test vectors](/docs/spec/test-vectors)).
   The protocol is written on three rules that hold in a model
   ([Confirmed and pending](/docs/architecture/confirmed-and-pending));
   what the model leaves out comes first, then the vectors.
2. The client API, written down for all three languages before the first
   client is built, so that the first does not settle what the others
   cannot follow.
3. `@mofu-sync/server`, `@mofu-sync/durable-objects`, `@mofu-sync/better-auth`
   and `mofu-seaorm` (SeaORM 2.0 and later), with one identity per sync actor. First used by
   Deadlock字幕 (Rust only, small data, sync not yet released).
4. `MofuSQLiteData` and `mofu-room` (Room 3.0 and later).
5. Paged tables, then partitions and rows that go with a row
   ([Where a row belongs](/docs/architecture/placement)).
6. Several identities per sync actor, several sync actors per device, turning
   someone away, and rows kept from someone. Pochical moves over last: it has users, and its clock-based
   ordering is replaced by the rule of [Conflict resolution](/docs/architecture/conflicts) when it does.
7. The layers outside the actor ([Downstream](/docs/architecture/downstream)):
   copies in R2 first, then the stream and what reads it. Designed now so
   that the change log is shaped for them; built after sync is.
8. A thin browser client (connects, keeps rows in memory, writes straight
   through; not local-first) when Pochical gets a web version.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite) wait until someone needs one. So does a binding for another
host (`@mofu-sync/rivet`), if that host can give what the server uses
([Decisions](/docs/project/decisions)).
