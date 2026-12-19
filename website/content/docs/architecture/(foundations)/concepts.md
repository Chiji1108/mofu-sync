---
title: Sync actors and identities
---

- **Sync actor.** A stateful actor on the server that owns a SQLite
  database, decides the order of the changes made to it and keeps the
  connected devices in sync with it. An app may have other actors that
  sync nothing; Mofu does not see those. To Mofu, a sync actor is a named
  container. Whether it belongs to one
  person, a group or an organization is up to the app. The app names each actor by
  its **kind**, which a sync definition provides (`workspace`, `person`), and an **id**.
  A device reaches it at `/sync/workspace/{id}`, and the Worker finds the Durable Object by the id.
- **Identity.** An opaque string that names who is connected. The app's sign-in
  (Better Auth, or anything else) produces it, and the app's Worker passes it to Mofu with each request (`routeSync`). Mofu never looks
  inside it.

Users, groups, organizations, members and roles are not Mofu concepts. An
app that needs them keeps them in its own tables, which may themselves be
synced.

In the clients, a sync actor is an `Actor`. In Swift, where that word already
means something else, the type is `SyncedActor`.

The design allows for these from the start:

- one device connected to several sync actors at once (its own, and each group
  it is in);
- several identities connected to one sync actor, each under different rules.

Work that crosses sync actors (showing a person's days to their group) is the
app's responsibility: which rows, changed how, written where. Mofu provides
what makes the transfer reliable ([From one sync actor to another](/docs/architecture/actor-to-actor)).
