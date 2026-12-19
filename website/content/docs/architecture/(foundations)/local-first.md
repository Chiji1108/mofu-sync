---
title: Local-first, and what Mofu is not
description: Where Mofu stands on the ideals of local-first, and what it leaves to something else.
---

Mofu Sync is a local-first sync engine. It adds sync to an app that keeps
its data in SQLite through a data
library: Drizzle, SQLiteData, Room or SeaORM. It does not make a data library of its
own. It sits inside the one the app chose.

| | |
| --- | --- |
| **What it is** | a local-first sync engine |
| **How it is built** | server-authoritative, one sync actor at a time |
| **In a line** | local-first by design, server-authoritative by choice |

- On the device, the app keeps using its own SQLite database through that
  library. Mofu adds a few tables and triggers to that database and moves
  changes in and out of it.
- On the server, the app's sync actors keep the same tables in their own
  SQLite. A sync actor is a Cloudflare Durable Object, or anything shaped
  like one ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu runs inside them, puts changes in order and
  relays them to every connected device.
- On a device, a synced table has one column that says the sync actor a row belongs to, which the app declares. Mofu adds
  no column of its own. Everything it
  keeps (versions, an outbox of unsent changes, cursors) is in tables of its own, prefixed
  `mofu_`, and they are the same few however many tables the app syncs. The
  app's models need no other field for sync. On the server, where every write
  goes through Mofu, it keeps columns of its own on each synced table
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)). What Mofu does put on a synced table
  is its triggers, and the rules of [What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to).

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
Mofu is the plumbing between the two SQLite databases. Each client is made
to sit inside one data library as that library's users expect: its table
declarations, its transactions, its way of telling the screen.

## What local-first means here

The app's data is on the device, in the app's own SQLite, in the app's
own tables. The app reads and writes it there, at once, with or without
a connection. The server is where devices meet, not where the app's
data lives first.

The term comes with ideals, and Mofu does not meet all of them. Where
it stands on each:

| Ideal | Mofu |
| --- | --- |
| Fast: no waiting on a network | yes: every read and write is the device's SQLite |
| Several devices | yes |
| Offline | yes, for reading and writing. What is shared moves again when the server is reached |
| Working together | yes, through a sync actor |
| Lasting: the data outlives the service | in part. Each device keeps its data, in an ordinary SQLite file, and the app goes on working on it. Sync stops |
| Private | no. The server reads the data, to check and resolve what is written |
| In the user's hands | as far as the app lets it be. Mofu keeps nothing of its own in the app's tables on a device, and no copy the app cannot read |

Three things follow, and they are meant:

- **Only a sync actor confirms a change.** Devices do not sync with
  each other ([Consistency model](/docs/architecture/consistency)).
- **The server reads the data.** There is no end-to-end encryption.
- **Without the server, sync stops.** Each device keeps what it holds
  and what it wrote; nothing new is shared until a server is there
  again.

Local-first is how Mofu is designed. It is not a promise that every
failure is survived or every case rescued: what Mofu leaves out on
purpose is on [Non-goals](/docs/project/non-goals).

## What it is not

- **Not a database, and not a data library.** It does not replace the app's
  store, its models or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not for every SQLite library.** Each client is made for the libraries
  it sits inside, and four are planned: Drizzle on SQLocal, SQLiteData,
  Room and SeaORM
  ([Packages](/docs/reference/packages), [Integrations](/docs/reference/integrations)). What it sits inside must give Mofu a
  few things, and SwiftData and Core Data do not
  ([What a client's two parts must give](/docs/reference/packages#what-a-clients-two-parts-must-give)).
  A client for a library that does can be written from
  [the specification](/docs/spec); none is promised.
- **Not a CRDT.** Each sync actor decides the order of its own changes, so
  every device ends at the same state without one ([Conflict resolution](/docs/architecture/conflicts)).
- **Not peer to peer.** Devices talk to the server only.
- **Not end-to-end encrypted.** The server holds the tables and checks what is
  written to them, so it reads the values. This is a property of the design,
  not something to add later.
- **Not for any server.** The server must be made of actors, each with its own
  SQLite ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu does not run on a shared database behind
  stateless handlers, and does not try to.
- **Not a way to keep history.** Mofu brings every device to the same
  latest state. What the values were on the way there is kept only while
  sync needs it: on a device until the server has answered, on the server
  for as long as a device that was away may need it ([Capturing the app's changes](/docs/architecture/device#capturing-the-apps-changes) and
  [What Mofu does there](/docs/architecture/server#what-mofu-does-there)). An app that shows history keeps it in a table of its own.
