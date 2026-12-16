---
title: Roadmap
---

1. The protocol and its vectors ([the protocol](/docs/spec), [Test vectors](/docs/spec/test-vectors)).
   The protocol is written on three rules that hold in a model
   ([Confirmed and pending](/docs/architecture/confirmed-and-pending));
   what the model leaves out comes first, then the vectors.
2. The client API, written down for every client before the first is
   built, so that the first does not settle what the others cannot
   follow ([The proposed API](/docs/ecosystem/packages#the-proposed-api)).
3. The server and the browser. Begun: the server's core and its Durable Object are built for tables held whole, by the partition and by the page, with
   values and counters ([Built](/docs/ecosystem/packages#built)). `@mofu-sync/server`,
   `@mofu-sync/durable-objects`, `@mofu-sync/d1`, `@mofu-sync/better-auth`
   and `@mofu-sync/client` with `@mofu-sync/sqlocal` and `@mofu-sync/drizzle`,
   with one identity per sync actor. Server,
   client and model are then one language: the rule for applying a change
   is one function used on both sides, the model is run against the real
   thing, and a change of design is tried in a day. The example app in a
   browser is its first user, and the demo on this site.
4. `MofuSQLiteData`. First tried in Pochical's iPhone app, with its
   widget, which reads and writes the same database from another process.
5. `mofu-room` (Room 3.0 and later): the second native client, tried
   against the first on the vectors and in the example app.
6. `mofu-seaorm` (SeaORM 2.0 and later), for desktop apps. Deadlock字幕
   uses it (Rust only, small data, sync not yet released).
7. Rows that follow a row
   ([Where a row belongs](/docs/architecture/placement)), and pages and partitions in each client
   that exists by then. The server and the browser's client have pages and partitions.
8. Several sync actors per device, in production. Who may connect, and rows that exclude someone, are built
   ([Access control](/docs/architecture/access)). Pochical moves its data over last: it has users, and its clock-based
   ordering is replaced by the rule of [Conflict resolution](/docs/architecture/conflicts) when it does.
9. The layers outside the actor ([Downstream](/docs/architecture/downstream)):
   copies in R2 first, then the stream and what reads it. Designed now so
   that what the core tells of a change is shaped for them; built after sync is.
10. `mofu studio`: the figures' drawings on a real app
    ([Observing](/docs/architecture/observing)). After the server and the
    first client, since until then there is only the model to observe.

Chapters that come with them ([Mofu Workspace](/docs/build)):

- **Search in a workspace**, next: what the device holds, offline, and then what the server has. The actor answers with a short excerpt of each
  message it finds, and only the one that is opened is brought to the device, with what is around it (`around`). Fetching every result
  would leave rows on the device that nobody opened, more with each search, and nothing lets go of them one by one. By `LIKE` first: each search
  reads every message once. Measured in workerd on one machine, a search for something rare took 1 ms at 10,000 messages, 9 ms at
  100,000 and 26 ms at 300,000; for something common, 1.5, 14 and 41 ms, and 1.4 rows read for each message. SQLite's
  own index of words (FTS5) finds no Japanese word inside a sentence, and its index of three letters finds none of two.
- **Search by meaning**, an advanced chapter once the stream has a reader: the reader makes a vector of each message and each photo
  (Workers AI, with a model that puts text and images in one space, such as EmbeddingGemma 2), and Vectorize finds what is near, for search and for *more like this*.
  It only ever gives candidates. The workspace's actor then says which of them this person may read and what they say now, so
  one that was deleted, edited or excludes them is not shown though the index is behind. The same rule would serve
  [the search across workspaces](/docs/build/search-across-workspaces).

What the browser cannot try is how Mofu sits inside each native library:
whether triggers may be made on Room's tables, whether a write from
outside reaches a library's observers, a widget's process. Those are met
at steps 4 to 6, each anew.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite alone) wait until someone needs one. So does a binding for another
host (`@mofu-sync/rivet`), if that host can give what the server uses
([Decisions](/docs/project/decisions)). Where each stands is on
[Integrations](/docs/ecosystem/integrations).
