---
title: "8. On the wire"
sidebar:
  order: 8
---

One WebSocket per device and sync actor. [The protocol](/protocol/) says what
is sent and what each side does on hearing it.

Mofu's own messages are protobuf, generated for each language with `buf`.
That is the only schema language in the project and the app never sees it.

The protocol is a document with test vectors that every implementation runs.
No implementation is the reference. A client depends on nothing but "run
SQL" and "run a transaction", so one for another SQLite library or another
language can be added by anyone.
