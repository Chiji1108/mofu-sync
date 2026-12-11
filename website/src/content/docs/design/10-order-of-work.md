---
title: "10. Order of work"
sidebar:
  order: 10
---

1. The protocol and its vectors ([the protocol](/protocol/), section [11](/protocol/11-what-the-vectors-must-cover/)).
2. The client API, written down for all three languages before the first
   client is built, so that the first does not settle what the others
   cannot follow.
3. `@mofu-sync/server`, `@mofu-sync/cloudflare`, `@mofu-sync/better-auth`
   and `mofu-seaorm`, with one identity per sync actor. First used by
   Deadlock字幕 (Rust only, small data, sync not yet released).
4. `MofuSQLiteData` and `mofu-room`.
5. Paged tables.
6. Several identities per sync actor, several sync actors per device, turning
   someone away. Pochical moves over last: it has users, and its clock-based
   ordering is replaced by the rule of section [5](/design/05-when-two-changes-meet/) when it does.
7. A thin browser client (connects, keeps rows in memory, writes straight
   through; not local-first) when Pochical gets a web version.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite) and bindings for other hosts (`@mofu-sync/rivet`) wait until
someone needs one.
