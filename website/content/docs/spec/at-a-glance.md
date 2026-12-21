---
title: At a glance
---

The pages after this one say exactly what each step is. These two pictures only
show where the steps sit.

The first diagram shows one full WebSocket connection. See [HTTPS exchange](/docs/spec/http) for the default request sequence.

```mermaid
sequenceDiagram
    participant D as Device
    participant A as Actor
    participant O as Another device
    D->>A: hello (cursor, synced identity)
    A->>D: welcome (identity, version, last batch, full resync or not)
    A->>D: changes, the last marked caught up and naming the last batch
    Note over D: drop what that batch covers, cursor = its version
    D->>A: push (batch n, the outbox up to n)
    Note over A: apply once, in one transaction
    A->>D: changes (what batch n did, and its batch result)
    Note over D: drop the outbox up to n, work the rows out again
    A->>O: changes (what batch n did)
    O->>A: push
    A->>O: changes (its own batch)
    A->>D: changes
```

The states a device passes through for one actor. Changes from the actor
may arrive in any state under Connected, and the app may write in any state
at all; a write only adds operations to the outbox.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: open the socket, send hello
    Connecting --> Disconnected: incompatible
    Connecting --> Refused: refused
    Connecting --> Connected: welcome
    state Connected {
        [*] --> CatchingUp
        CatchingUp --> Idle: caught up, nothing to send
        CatchingUp --> InFlight: caught up, operations to send
        Idle --> InFlight: the app writes, push
        InFlight --> Idle: the batch is confirmed, the outbox is empty
        InFlight --> InFlight: the batch is confirmed, push the next
    }
    Connected --> Disconnected: the socket is lost
    Connected --> Refused: refused
    Refused --> Connecting: the app has it connect
```
