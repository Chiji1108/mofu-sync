---
title: At a glance
---

The pages after this one say exactly what each step is. These two pictures only
show where the steps sit.

The messages, in the order of one ordinary connection:

```mermaid
sequenceDiagram
    participant D as Device
    participant A as Actor
    participant O as Another device
    D->>A: hello (cursor, answered, batch in flight)
    A->>D: welcome (version, last batch, kept answer)
    Note over D: settle the batch in flight
    A->>D: changes, the last marked caught up
    Note over D: cursor = welcome's version
    D->>A: push (batch n, the log up to n)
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
at all; a write only adds operations to the log.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: open the socket, send hello
    Connecting --> Disconnected: refuse
    Connecting --> Connected: welcome
    state Connected {
        [*] --> Settling
        Settling --> CatchingUp: the batch in flight is settled
        CatchingUp --> Idle: caught up, nothing to send
        CatchingUp --> InFlight: caught up, operations to send
        Idle --> InFlight: the app writes, push
        InFlight --> Idle: answer, the log is empty
        InFlight --> InFlight: answer, push the next batch
    }
    Connected --> Disconnected: the socket is lost
    Connected --> TurnedAway: closed, the identity may not connect
    TurnedAway --> [*]
```
