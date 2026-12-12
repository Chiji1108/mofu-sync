---
title: "Why Mofu?"
description: What Mofu is for, and when something else fits better.
---

Mofu is for an app that keeps its data in SQLite through Drizzle, SQLiteData,
Room or SeaORM and wants the same data on a person's other devices, or shared with
other people, without changing how the app reads and writes.

## No new data layer

Mofu does not make a data library. Good ones exist, and an app has chosen
one. So the app keeps what it has:

- **Its data library.** SeaORM, SQLiteData or Room. Each client is made to
  sit inside one library as that library's users expect
  ([Packages](/docs/ecosystem/packages)). The models and the queries
  stay as they are.
- **Its database.** Mofu syncs the SQLite file the app already opens. Tables
  that are not synced sit beside the synced ones, join with them and are
  written in the same transaction.
- **Its tables.** Mofu adds no column. What it keeps is in tables of its
  own, prefixed `mofu_`. A synced table holds to a few rules, such as a key
  made on the device
  ([what a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to)).
- **Its sign-in and its rules.** The app says who is connected and what they
  may do ([Access control](/docs/architecture/access)).

## One protocol, written down

The protocol is a document with test vectors that every implementation
runs. No implementation is the reference, so a client for another language
or another SQLite library can be written from
[the specification](/docs/spec) alone.

## A server that is asleep most of the time

Each unit of data (a person, a group) is a sync actor: a Cloudflare Durable
Object with a SQLite of its own. It decides the order of its changes, so
every device ends in the same state without a CRDT
([Conflict resolution](/docs/architecture/conflicts)). It sleeps when
nothing is said to it.

Mofu is designed to be cheap to run before it is designed to be fast to
sync. That is a design goal, not a measured result: nothing is built yet.
[Cost](/docs/architecture/cost) says what is given up for it and which
numbers will be published.

## When something else fits better

Mofu is not a database, not peer to peer and not end-to-end encrypted, and
it needs a server made of actors. It serves the libraries it has a client
for, which leaves out an app on SwiftData or Core Data.
[What it is not](/docs/what-is-mofu-sync#what-it-is-not) has the whole list.
