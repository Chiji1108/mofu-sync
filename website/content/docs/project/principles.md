---
title: Design principles
description: The few choices that the rest of the design follows from.
---

1. **Mofu is not a data library; it sits inside one.** The store, the
   models and the queries stay the app's, in the library the app chose. On
   a device, Mofu adds its own tables and triggers, and never requires a
   change to the app's tables. On the server, where every write already
   goes through Mofu, it keeps its own columns on each synced table
   ([What Mofu does there](/docs/architecture/server#what-mofu-does-there))
   ([Synced tables](/docs/concepts/synced-tables),
   [Packages](/docs/reference/packages)). Four rules decide what a client
   takes on:
   - **It owns synchronization**: everything sync needs to be correct.
   - **It fits the platform**: whatever makes sync safe and easy to use
     on each one.
   - **It reuses what exists**: it has no data library, query builder or
     auth of its own.
   - **It leaves the app's decisions to the app.**
2. **Mofu knows two things: a sync actor and an identity.** Users, groups,
   roles and members belong to the app
   ([Sync actors](/docs/concepts/sync-actors)).
3. **The sync actor decides.** It puts its changes in one order and judges
   each against the app's rules, so devices agree without a CRDT
   ([Conflict resolution](/docs/architecture/conflicts)). Each actor is
   the authority for its own data and for nothing else
   ([Consistency and guarantees](/docs/concepts/consistency-and-guarantees)).
4. **A device is told only what its own work needs.** A device and an
   actor agree on how a change is represented. What the server does with
   the change is the server's alone, and can change without releasing a
   client ([The sync definition](/docs/architecture/definition)).
5. **State, and no more history than needed.** Mofu brings every device to
   the same latest state. A sync actor keeps no log of changes: a device
   that was away is sent what its rows have become. A delete is remembered
   as a tombstone, for 90 days. A device keeps an outbox of what it has yet
   to send. Neither keeps anything permanently that grows with the number of
   edits. What a sync actor does keep permanently is one number for each
   device that has sent to it
   ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)).
6. **Cheap to run before fast to sync.** The device's own SQLite serves
   the person at the screen, so the server may take a moment
   ([Cost](/docs/architecture/cost)).
7. **Search belongs to the app; bringing rows in belongs to Mofu.** Mofu
   has no query language. A device holds part of a large table, and the
   app asks for the rows it wants by key
   ([Partial sync](/docs/concepts/partial-sync)).
8. **The protocol comes first.** A written protocol and shared test
   vectors come before any client; each client is one
   implementation ([On the wire](/docs/spec)).
9. **Correct before complete.** What Mofu promises holds without
   exception. Not every case is covered: where Mofu cannot continue
   safely, it stops and says so, and it never silently loses a local
   change ([Non-goals](/docs/project/non-goals)).
