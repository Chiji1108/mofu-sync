---
title: Local-first, and what Mofu is not
description: Which local-first ideals Mofu meets, and what it leaves to other tools.
---

Mofu Sync is a local-first sync engine. It adds sync to an app that stores
its data in SQLite through a data
library: Drizzle, SQLiteData, Room or SeaORM. Mofu is not a data library
itself. It runs inside the one the app chose.

| | |
| --- | --- |
| **What it is** | a local-first sync engine |
| **Architecture** | server-authoritative, one sync actor at a time |
| **In a line** | local-first by design, server-authoritative by choice |

- On the device, the app keeps using its own SQLite database through that
  library. Mofu adds a few tables and triggers to that database and moves
  changes in and out of it.
- On the server, the app's sync actors keep the same tables in their own
  SQLite. A sync actor is a Cloudflare Durable Object, or anything shaped
  like one ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu runs inside each actor, orders changes and
  relays them to every connected device.
- On a device, a synced table has one column that names the sync actor a row belongs to, and the app declares it. Mofu adds
  no column of its own. Everything Mofu
  keeps (versions, an outbox of unsent changes, cursors) lives in its own tables, prefixed
  `mofu_`, and they are the same few tables however many tables the app syncs. The
  app's models need no other field for sync. On the server, where every write
  goes through Mofu, it keeps its own columns on each synced table
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)). What Mofu does add to a synced table
  is its triggers, and the rules in [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to).

```mermaid
flowchart LR
    subgraph device [Device]
        app[The app]
        lib[Its data library]
        db[(The app's SQLite<br/>with Mofu's tables and triggers)]
        client[Mofu client]
        app --> lib --> db
        client <--> db
    end
    subgraph server [Server]
        worker[The app's Worker<br/>sign-in, which sync actor]
        subgraph actor [Sync actor]
            core[Mofu<br/>order, rules, versions]
            adb[(The actor's SQLite<br/>the same tables)]
            core <--> adb
        end
        worker --> core
    end
    client <-->|WebSocket| worker
```

The app brings its database, its sign-in and its rules for who may do what.
Mofu is the plumbing between the two SQLite databases. Each client is built
to fit inside one data library the way that library's users expect: its table
declarations, its transactions, its way of notifying the UI.

## What local-first means here

The app's data is on the device, in the app's own SQLite, in the app's
own tables. The app reads and writes it there, immediately, with or without
a connection. The server is where devices meet, not the first home of the
app's data.

The term comes with ideals, and Mofu does not meet all of them. Here is
where it stands on each:

| Ideal | Mofu |
| --- | --- |
| Fast: no waiting on a network | yes: every read and write goes to the device's SQLite |
| Multiple devices | yes |
| Offline | yes, for reading and writing. Shared data syncs again when the server is reachable |
| Collaboration | yes, through a sync actor |
| Longevity: the data outlives the service | in part. Each device keeps its data in an ordinary SQLite file, and the app keeps working on it. Sync stops |
| Privacy | no. The server reads the data, to check and resolve what is written |
| User control | as far as the app allows. On a device, Mofu keeps nothing of its own in the app's tables, and no copy the app cannot read |

Three consequences follow, and they are intentional:

- **Only a sync actor confirms a change.** Devices do not sync with
  each other ([Consistency model](/docs/architecture/consistency)).
- **The server reads the data.** There is no end-to-end encryption.
- **Without the server, sync stops.** Each device keeps what it holds
  and what it wrote; nothing new is shared until a server is available
  again.

Local-first describes how Mofu is designed. It is not a promise that Mofu
survives every failure or rescues every case: what Mofu leaves out on
purpose is listed in [Non-goals](/docs/project/non-goals).

## What it is not

- **Not a database, and not a data library.** It does not replace the app's
  store, its models or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not for every SQLite library.** Each client is built for the libraries
  it runs inside, and four are planned: Drizzle on SQLocal, SQLiteData,
  Room and SeaORM
  ([Packages](/docs/reference/packages), [Integrations](/docs/reference/integrations)). The library must give Mofu a
  few things, and SwiftData and Core Data do not
  ([What a client's two parts must give](/docs/reference/packages#what-a-clients-two-parts-must-give)).
  A client for a library that does can be written from
  [the specification](/docs/spec); none is promised.
- **Not a CRDT.** Each sync actor decides the order of its own changes, so
  every device reaches the same state without one ([Conflict resolution](/docs/architecture/conflicts)).
- **Not peer to peer.** Devices talk only to the server.
- **Not end-to-end encrypted.** The server holds the tables and checks what is
  written to them, so it reads the values. This is a property of the design,
  not something to add later.
- **Not for any server.** The server must be made of actors, each with its own
  SQLite ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu does not run on a shared database behind
  stateless handlers, and does not try to.
- **Not a way to keep history.** Mofu brings every device to the same
  latest state. Earlier values are kept only while
  sync needs them: on a device until the server has answered, on the server
  for as long as a device that was away may need them ([Capturing the app's changes](/docs/architecture/device#capturing-the-apps-changes) and
  [What Mofu does there](/docs/architecture/server#what-mofu-does-there)). An app that shows history keeps it in its own table.
