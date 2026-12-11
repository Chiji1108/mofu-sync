---
title: Actor state
---

Beside the app's tables, in the same database:

- **actor id**: 16 random bytes, made when the actor's tables are first
  created. An actor whose database is put back from a copy is given a new
  one: it is no longer the actor its devices last spoke to.
- **version**: a counter, 0 in a new actor. Every row change the actor
  applies takes the next number.
- **row versions**: for each row, the version at which it was inserted.
- **column versions**: for each column of each row, the version of the
  change that last set it.
- **deleted keys**: for each deleted row, its table, key, the version of the
  delete and when it was made, until the actor forgets it ([Forgetting deleted keys (tombstone expiry)](/docs/spec/actor-state#forgetting-deleted-keys-tombstone-expiry)).
- **floor**: the version of the newest delete the actor has forgotten. 0
  while it has forgotten none.
- **clients**: for each client id, the number of the last batch applied from
  it, the answer that was sent, the cursor it gave in its last hello and
  when that was.

## Forgetting deleted keys (tombstone expiry)

The app sets a period, or says never. The actor forgets deleted keys oldest
first, and may forget one only when both hold:

- the delete is older than the period;
- every client that has said hello within the period gave a cursor at or
  above the delete's version.

The first keeps a promise to the app (below). The second only spares
devices a restart: a device whose cursor is below the floor is sent the
whole actor again ([welcome or refuse](/docs/spec/connecting#welcome-or-refuse)), so every device ends in the same state
wherever the floor is.

What forgetting changes:

- An *insert* whose key was deleted and forgotten makes the row anew. The
  actor cannot tell it from the first insert of a row it never had. So the
  promise is: **an insert younger than the period never brings back a
  deleted row; an older one may.** It can be older only if it was never
  sent (a device offline for longer than the period) or if the database was
  restored from a copy made before the period.
- An *update* or *delete* of a forgotten row is answered as for any missing
  row ([What the actor does with a batch](/docs/spec/sending#what-the-actor-does-with-a-batch)). Forgetting does not change it.

After the same period the actor may drop the answer it kept for a client.
It never drops the client's last batch number: that number is what stops a
batch from being applied twice, however late it is sent again.
