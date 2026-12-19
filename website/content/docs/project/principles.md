---
title: Design principles
description: The few choices the rest of the design follows from.
---

1. **Mofu is not a data library; it sits inside one.** The store, the
   models and the queries stay the app's, in the library it chose. On a
   device Mofu adds tables of its own and triggers, and never asks for a
   change to the app's tables. On the server, where every write already
   goes through Mofu, it keeps columns of its own on each synced
   table ([What Mofu does there](/docs/architecture/server#what-mofu-does-there))
   ([Tables](/docs/architecture/tables),
   [Packages](/docs/reference/packages)). What a client takes on is
   settled by four rules:
   - **It owns synchronization**: whatever sync needs to be correct.
   - **It fits the platform**: what makes sync safe and easy to use on
     each one.
   - **It reuses what exists**: no data library, query builder or auth
     of its own.
   - **It leaves the app's decisions to the app.**
2. **Mofu knows two things: a sync actor and an identity.** Users, groups,
   roles and members are the app's
   ([Sync actors and identities](/docs/architecture/concepts)).
3. **The sync actor decides.** It puts its changes in one order and judges
   each against the app's rules, so devices agree without a CRDT
   ([Conflict resolution](/docs/architecture/conflicts)). Each actor is
   the authority for its own data and for nothing else
   ([Consistency model](/docs/architecture/consistency)).
4. **A device is told only what its own work needs.** What a device and
   an actor agree on is how a change is represented. What the server
   makes of it is the server's alone, and can change without a client
   released ([The sync definition](/docs/architecture/definition)).
5. **State, and no more history than is needed.** Mofu brings every
   device to the same latest state. A sync actor keeps the changes of a
   recent period, for devices that were away; a device keeps an outbox of
   what it has yet to send. Neither keeps anything for good that grows
   with the number of edits. What a sync actor does keep for good is one
   number for each device that has sent to it, and the tombstones where
   the app says never to expire them
   ([On the server](/docs/architecture/server#what-mofu-does-there)).
6. **Cheap to run before fast to sync.** The person at the screen is served
   by the device's own SQLite, so the server may take a moment
   ([Cost](/docs/architecture/cost)).
7. **Searching is the app's; bringing rows in is Mofu's.** Mofu has no
   query language. A large table is held in part, and the app asks for the
   rows it wants by key ([Partial sync](/docs/architecture/partial-sync)).
8. **The protocol comes first.** A written protocol and shared test
   vectors are written before any client; each client is one implementation
   ([On the wire](/docs/spec)).
9. **Correct before complete.** What is promised holds without
   exception. Not every case is covered: where Mofu cannot go on safely
   it stops and says so, and it never silently loses a local change
   ([Non-goals](/docs/project/non-goals)).
