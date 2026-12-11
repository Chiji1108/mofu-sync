---
title: "2. The two things Mofu knows"
sidebar:
  order: 2
---

- **Sync actor.** A stateful actor on the server that owns a SQLite
  database, decides the order of the changes made to it and keeps the
  connected devices in step with it. An app may have other actors that
  sync nothing; Mofu does not see those. To Mofu a sync actor is a named
  container. Whether it belongs to one
  person, a group or an organization is the app's business; the app chooses
  the names (`user:{id}`, `group:{id}`).
- **Identity.** An opaque string naming who is connected. The app's sign-in
  (Better Auth, anything) produces it and hands it to Mofu. Mofu never looks
  inside it.

Users, groups, organizations, members and roles are not Mofu's concepts. An
app that needs them keeps them in its own tables, which may themselves be
synced.

The clients' API spells the name out (`syncActor`). `actor` alone already
means something else in Swift.

From the start the design allows:

- one device connected to several sync actors at once (its own, and each group
  it is in);
- several identities connected to one sync actor, each under different rules.

Work that crosses sync actors (showing a person's days to their group) is the
app's: which rows, changed how, put where. Mofu gives it what makes the
passing sure (section [7.6](/design/07-on-the-server/#76-from-one-sync-actor-to-another)).
