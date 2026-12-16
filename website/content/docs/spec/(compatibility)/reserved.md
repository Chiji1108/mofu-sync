---
title: Reserved for later
---

Not in version 1; the message layouts keep space for them.

- Sending what is said only to some sockets: those that hold a
  partition, or have a channel open
  ([Presence and broadcast](/docs/spec/presence-and-broadcast)).
- Pages asked *after* an arrival version and *around* a key: what a chat needs that opens at a message
  from last year, with the messages next to it. A range may lie anywhere already; what is missing is the
  two requests, and how an app says that it wants to read on from a range that is not the head.
- A lighter resync: the device names the keys it holds and the actor says
  which are gone, in place of sending every row.
- A full resync from a stored copy: to a device that says in hello that it can take one, welcome names a copy of the actor as it
  was at some version, kept outside the actor (an object in R2), and the
  device takes that and then catches up from that version on. The
  actor is not woken to send every row. A device that does not say so is sent the rows as ever, so a client of version 1 goes on as it is. What the copy
  leaves to send is a difference since a version, and no new kind of one. Open with it: rows that exclude an
  identity, which no shared copy may hold; a copy for each partition; how
  fresh a copy must be, since the tombstones must still reach back to it;
  and who may fetch it ([Copies](/docs/architecture/downstream#copies)).
- Delivering each change downstream, outside the actor, as it is
  made ([Downstream](/docs/architecture/downstream)). Not for catching
  up: a device the tombstones no longer reach takes the actor whole, which is bounded by
  the actor's size and not by how long the device was away.
