---
title: Design principles
description: The few choices the rest of the design follows from.
---

1. **Mofu is not a data library; it sits inside one.** The store, the
   models and the queries stay the app's, in the library it chose. Mofu
   adds tables of its own and triggers, and nothing else
   ([Tables](/docs/architecture/tables),
   [Packages](/docs/architecture/packages)).
2. **Mofu knows two things: a sync actor and an identity.** Users, groups,
   roles and members are the app's
   ([Sync actors and identities](/docs/architecture/concepts)).
3. **The sync actor decides.** It puts its changes in one order and judges
   each against the app's rules, so devices agree without a CRDT
   ([Conflict resolution](/docs/architecture/conflicts)).
4. **State, and no more history than is needed.** Mofu brings every
   device to the same latest state. A sync actor keeps the changes of a
   recent period, for devices that were away; a device keeps a log of
   what it has yet to send. Neither keeps anything for good that grows
   with the number of edits. What a sync actor does keep for good is one
   number for each device that has sent to it, and the deleted keys where
   the app says never to forget them
   ([On the server](/docs/architecture/server#what-mofu-does-there)).
5. **Cheap to run before fast to sync.** The person at the screen is served
   by the device's own SQLite, so the server may take a moment
   ([Cost](/docs/architecture/cost)).
6. **Searching is the app's; bringing rows in is Mofu's.** Mofu has no
   query language. A large table is held in part, and the app asks for the
   rows it wants by key ([Partial sync](/docs/architecture/partial-sync)).
7. **The protocol comes first.** A written protocol and shared test
   vectors are written before any client; each client is one implementation
   ([On the wire](/docs/architecture/wire)).
