---
title: Reserved for later
---

Not in version 1; the message layouts keep space for them.

- Further kinds of column change beside a value to set and an amount to
  add, such as the changed part of a document.
- Messages an actor passes to the other sockets without keeping.
- Tables divided into partitions by a column that is never changed, of
  which a device holds the ones it asks for. Held ranges, heads and page
  requests would then name a partition
  ([Partial sync](/docs/architecture/partial-sync#what-a-device-holds-of-a-table)).
- A lighter restart: the device names the keys it holds and the actor says
  which are gone, in place of sending every row.
