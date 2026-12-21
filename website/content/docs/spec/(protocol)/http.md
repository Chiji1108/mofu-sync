---
title: HTTPS exchange
description: Initial sync, incremental pulls, commands and recovery in independent HTTP requests.
---

Every SDK can sync without opening a socket. A visit is a POST to the actor's normal route, for example `https://example.org/sync/notebook/home`. Percent-encode the actor id as one path segment. The SDKs require HTTPS outside of loopback development. Use a base URL without credentials, query or fragment. Sync and file requests reject HTTP redirects.

The Worker splits the path before decoding each segment, so an encoded slash stays inside an id. Malformed escapes, invalid UTF-8 or a NUL in a segment return HTTP 400. A well-formed route with an unknown actor kind returns 404.

## Framing

Use `Content-Type: application/vnd.mofu.sync`. Each frame starts with a four-byte unsigned big-endian length followed by exactly that many protobuf bytes. Request frames contain `mofu.v1.FromDevice`. Response frames contain `mofu.v1.FromActor`. The maximum frame size and maximum total request size including prefixes are each 32 MiB. A zero length, truncated prefix or truncated message is invalid. HTTP chunks may split a frame or contain several frames.

The request starts with [hello](/docs/spec/connecting#hello) and carries at most one additional command. A hello alone pulls changes. The optional command is a `push`, `ask` or `attach`. There is no `next` in a POST. The response stream pulls the next part as its consumer reads. The service returns `Cache-Control: no-store`.

## Authentication

Verify the caller on each request. Native clients use a bearer header. A browser can send its session cookie. The Worker enforces origin policy, derives the account id, and passes the verified identity to the Durable Object. The object keys batch history by account and client id. An installation id, when needed, also comes from authentication. A device cannot assert it through the sync payload or a header copied through the Worker.

A request with no identity receives HTTP 401. A disallowed origin receives 403. Malformed or oversized requests receive 400 or 413. Once a visit starts, a refusal or an incompatible contract is a protobuf message even on a successful HTTP response.

## Order

1. The actor welcomes the client or rejects the visit. Check the identity, contract and last acknowledged batch before accepting changes.
2. The actor sends a full snapshot or the difference after the committed cursor. A client stages intermediate parts. The final part commits the rows, outcomes and cursor together. Retry from committed state after a partial response.
3. On a single-part incremental catch-up the actor can execute the command. A push produces changes with the batch result even if no row changed. An ask produces a page. An attachment announcement produces its decision.
4. A full resync or multi-part catch-up defers the command. Recompute the outstanding work after committing the catch-up. For a push, the previous visit may have applied it already. Keep the same batch number and payload until the actor has answered.
5. Require a complete catch-up before considering the visit successful. Discard a broken stream and retry. A visit never requires a previous WebSocket session.

```mermaid
sequenceDiagram
    participant D as Device
    participant A as Durable Object
    D->>A: POST hello
    A-->>D: welcome + snapshot through version 5
    Note over D: Commit local edit and batch 7
    D->>A: POST hello at 5 + push 7
    Note over A: Commit batch 7 and version 6
    A--xD: Response lost
    D->>A: POST hello at 5
    A-->>D: welcome + changes through 6 + result of 7
    Note over D: Commit result and remove answered writes
```

## Optional realtime

A client can poll while active, issue one explicit pass or add a WebSocket. The full socket protocol carries sync, presence and broadcast. Native clients can instead open the actor URL over WSS with `?notify`. The socket authenticates and sends one binary hello. The actor assigns a fresh connection key and checks the contract and access, including after hibernation. It sends a binary welcome with no snapshot. The device immediately pulls over HTTPS to close the race with connection setup.

After a committed change, an authorized notification socket receives the text `changed`. This signals that the actor's version advanced. It carries no data, identity, row key or edit count. Duplicate notifications can coalesce. `ping` receives `pong`. No other client messages are permitted after hello. A lost channel reconnects with backoff. Polling and sending continue independently. watchOS omits this channel entirely.
