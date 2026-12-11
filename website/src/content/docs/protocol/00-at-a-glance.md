---
title: "At a glance"
sidebar:
  order: 0
---

The sections below say exactly what each step is. These two pictures only
show where the steps sit.

The messages, in the order of one ordinary connection:

```mermaid
sequenceDiagram
    participant D as Device
    participant A as Actor
    participant O as Another device
    D->>A: hello (cursor, batch in flight)
    A->>D: welcome (version, last batch, kept answer)
    Note over D: settle the batch in flight (4.3)
    A->>D: changes, the last marked caught up
    Note over D: cursor = welcome's version
    D->>A: push (batch n)
    Note over A: apply once, in one transaction
    A->>D: answer (batch n, results, settled values)
    Note over D: cursor = the answer's version
    A->>O: changes
    O->>A: push
    A->>O: answer
    A->>D: changes
```

The states a device passes through for one actor. Changes from the actor
may arrive in any state under Connected, and the app may write in any state
at all; a write only adds marks.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: open the socket, send hello
    Connecting --> Disconnected: refuse
    Connecting --> Connected: welcome
    state Connected {
        [*] --> Settling
        Settling --> CatchingUp: the batch in flight is settled (4.3)
        CatchingUp --> Idle: caught up, nothing to send
        CatchingUp --> InFlight: caught up, a batch or marks to send
        Idle --> InFlight: the app writes, push
        InFlight --> Idle: answer, no marks waiting
        InFlight --> InFlight: answer, push the next batch
    }
    Connected --> Disconnected: the socket is lost
    Connected --> TurnedAway: closed, the identity may not connect
    TurnedAway --> [*]
```
