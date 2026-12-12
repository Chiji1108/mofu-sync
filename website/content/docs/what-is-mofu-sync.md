---
title: "What is Mofu Sync?"
description: Sync that sits inside the data library your app already uses.
---

Mofu Sync adds sync to an app that keeps its data in SQLite through a data
library: Drizzle, SQLiteData, Room or SeaORM. It does not make a data library of its
own. It sits inside the one the app chose.

- On the device, the app keeps using its own SQLite database through that
  library. Mofu adds a few tables and triggers to that database and moves
  changes in and out of it.
- On the server, the app's sync actors keep the same tables in their own
  SQLite. A sync actor is a Cloudflare Durable Object, or anything shaped
  like one ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu runs inside them, puts changes in order and
  relays them to every connected device.
- On both sides, Mofu adds no column to the app's tables. Everything it
  keeps (versions, an outbox of unsent changes, cursors) is in tables of its own, prefixed
  `mofu_`, and they are the same few however many tables the app syncs. The
  app's models need no field for sync. What Mofu does put on a synced table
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

## What it is not

- **Not a database, and not a data library.** It does not replace the app's
  store, its models or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not for every SQLite library.** Each client is made for the libraries
  it sits inside, and four are planned: Drizzle on SQLocal, SQLiteData,
  Room and SeaORM
  ([Packages](/docs/ecosystem/packages), [Integrations](/docs/ecosystem/integrations)). What it sits inside must give Mofu a
  few things, and SwiftData and Core Data do not
  ([What a client's two parts must give](/docs/ecosystem/packages#what-a-clients-two-parts-must-give)).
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
