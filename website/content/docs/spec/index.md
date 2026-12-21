---
title: Protocol specification
description: What a device and a sync actor say to each other, and what each must do on hearing it.
---

Status: draft of protocol version 1. The server and the four clients implement the shared protocol
([Built](/docs/reference/packages#built)). A first set
of vectors is written by the model; [Test vectors](/docs/spec/test-vectors)
lists the cases they must cover, and says which are still missing.

These pages say what a device and an actor say to each other and what each
must do on hearing it. How a device finds an actor, and how the actor learns
who is calling, belong to the app. The reasons behind the rules are in the
Architecture pages; where the two disagree, these pages are right.

Start with [At a glance](/docs/spec/at-a-glance), then
[Terms](/docs/spec/terms).

## On the wire

[HTTPS exchanges](/docs/spec/http) carry all durable synchronization.
A WebSocket is optional for realtime updates. Both use protobuf messages
generated from one wire definition. The app declares its tables separately
in the [Mofu schema](/docs/sdk).

A device sends `mofu.v1.FromDevice` and an actor sends
`mofu.v1.FromActor`, each one message in one length-prefixed HTTP frame or binary WebSocket frame. Both are in
`proto/mofu/v1/sync.proto` of `@mofu-sync/definition`, beside the
manifest's. A message of rows names its tables and their columns once,
and each row says them by their place in that list. A row generation and
an attachment id are sent as their bytes, and so is what a column of bytes
holds. What an app says of itself in a presence or an event is sent as
JSON text.

An integer has 64 bits on the wire, and a synced integer has fewer
([Terms](/docs/spec/terms)). An actor rejects an operation that says an
integer outside that range, whatever the integer is of, and applies the
others of its batch. Any other message that says one is no message.

A number is sent as an integer where it is a whole number in that range, and as a 64-bit float otherwise, whatever
the type of its column: 3.0 in a column of floats arrives as the integer 3. A reader takes either for a column of
floats.

The bytes of an attachment are the one thing that does not cross it:
they go to the server and come from it by HTTP, at a URL beside the
socket's ([Attachments](/docs/spec/attachments)).

The protocol is a document with test vectors that every implementation
runs. No implementation is the reference. A client depends on nothing
but "run SQL" and "run a transaction", so one for another SQLite library
or another language can be added by anyone.
