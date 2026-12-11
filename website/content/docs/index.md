---
title: "What is Mofu Sync?"
description: Sync for the SQLite database your app already has.
---

Mofu Sync adds sync to an app that already keeps its data in SQLite.

- On the device, the app keeps using its own SQLite database through its own
  library (SeaORM, SQLiteData, Room). Mofu adds a few tables and triggers to
  that database and moves changes in and out of it.
- On the server, the app's sync actors keep the same tables in their own
  SQLite. A sync actor is a Cloudflare Durable Object, or anything shaped
  like one ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu runs inside them, puts changes in order and
  passes them on to every connected device.
- On both sides, Mofu adds no column to the app's tables. Everything it
  keeps (versions, a log of unsent changes, cursors) is in tables of its own, prefixed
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

- **Not a database.** It does not replace the app's store or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not a CRDT.** Each sync actor decides the order of its own changes, so
  every device ends at the same state without one ([Conflict resolution](/docs/architecture/conflicts)).
- **Not peer to peer.** Devices talk to the server only.
- **Not end-to-end encrypted.** The server holds the tables and checks what is
  written to them, so it reads the values. This is a property of the design,
  not something to add later.
- **Not for any server.** The server must be made of actors, each with its own
  SQLite ([What the server must be](/docs/architecture/server#what-the-server-must-be)). Mofu does not run on a shared database behind
  stateless handlers, and does not try to.
- **Not a history on the server.** Mofu brings every device to the same
  latest state. What the values were on the way there is not kept by the
  sync actor or carried between devices ([Capturing the app's changes](/docs/architecture/device#capturing-the-apps-changes) and
  [What Mofu does there](/docs/architecture/server#what-mofu-does-there)). An app that shows history keeps it in a table of its own.
