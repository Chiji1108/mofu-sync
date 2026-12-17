---
title: Protocol specification
description: What a device and a sync actor say to each other, and what each must do on hearing it.
---

Status: draft of protocol version 1. A server and a JavaScript client follow it in part, with messages as JSON
([Built](/docs/ecosystem/packages#built)). A first set
of vectors is written by the model; [Test vectors](/docs/spec/test-vectors)
lists the cases they must cover, and says which are still missing.

These pages say what a device and an actor say to each other and what each
must do on hearing it. How a device finds an actor, and how the actor learns
who is calling, belong to the app. The reasons behind the rules are in the
Architecture pages; where the two disagree, these pages are right.

Start with [At a glance](/docs/spec/at-a-glance), then
[Terms](/docs/spec/terms).

## On the wire

One WebSocket per device and sync actor. Mofu's own messages are
protobuf, generated for each language with `buf`. That is the only
schema language in the project and the app never sees it.

The bytes of an attachment are the one thing that does not cross it:
they go to the server and come from it by HTTP, at a URL beside the
socket's ([Attachments](/docs/spec/attachments)).

The protocol is a document with test vectors that every implementation
runs. No implementation is the reference. A client depends on nothing
but "run SQL" and "run a transaction", so one for another SQLite library
or another language can be added by anyone.
