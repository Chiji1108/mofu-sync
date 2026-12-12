---
title: Reserved for later
---

Not in version 1; the message layouts keep space for them.

- Further kinds of column change beside a value to set and an amount to
  add, such as the changed part of a document.
- Messages an actor passes to the other sockets without keeping
  ([Presence and broadcast](/docs/architecture/passed-on)). Designed, and
  not yet written as protocol: the message, what the actor keeps with a
  socket, and what a new socket is sent.
- A lighter restart: the device names the keys it holds and the actor says
  which are gone, in place of sending every row.
- A restart from a stored copy: welcome names a copy of the actor as it
  was at some version, kept outside the actor (an object in R2), and the
  device takes that and then the change log from that version on. The
  actor is not woken to send every row. Open with it: rows kept from an
  identity, which no shared copy may hold; a copy for each partition; how
  fresh a copy must be, since the change log must still reach back to it;
  and who may fetch it ([Copies](/docs/architecture/downstream#copies)).
- Handing each entry of the change log on, outside the actor, as it is
  made ([Downstream](/docs/architecture/downstream)). Not for catching
  up: a device behind the log takes the actor whole, which is bounded by
  the actor's size and not by how long the device was away.
