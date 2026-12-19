---
title: Consistency model
description: Who decides what, what a device can rely on, and the trade-offs.
---

Mofu Sync is a local-first sync engine. Its architecture is
server-authoritative, one sync actor at a time: local-first by design,
server-authoritative by choice.

- **A device owns its local state and its pending changes.** It reads
  and writes its own SQLite, connected or not, and keeps what it has
  not yet sent.
- **A sync actor owns the shared state, and decides how changes are
  applied to it.** It puts them in one order, resolves each one, and tells
  every device what it now holds.

Each actor has a single authority, and an app has many: every person,
group or document that is a sync actor decides for itself and for
nothing else.

Local-first describes how Mofu is designed. It is not a promise that
nothing can stop it. [What local-first means here](/docs/architecture/local-first#what-local-first-means-here)
lists which local-first ideals Mofu meets and which it does not.

## Who holds what

| | Holds | Decides |
| --- | --- | --- |
| **A device** | its confirmed copy of each actor it syncs; its outbox | what its app sees in the meantime: the confirmed rows with its own pending changes on top |
| **A sync actor** | the shared rows, their versions, the tombstones of a period | the order of changes; the result of each; who may connect and write |

A device is not a cache. Its outbox is a record the server cannot
recreate, and Mofu's guarantees about it are as strong as those about the
server's rows ([What always holds](/docs/architecture/invariants)).

Anything else an app has beside its actors, such as its list of them or a [projection](/docs/architecture/downstream), holds nothing
a change waits for.

## Inside one sync actor

| A device can rely on | How |
| --- | --- |
| **One order.** Every device receives the actor's changes in the order the actor applied them | the actor is one Durable Object, with one thread and one SQLite |
| **A consistent snapshot.** What a device holds as confirmed is what the actor held at one version: every row of the parts it syncs, nothing from later | a cursor, and a single ordered stream of changes from the actor |
| **Its own writes.** The app reads what it wrote immediately, before the server has heard of it | pending changes over confirmed rows |
| **Convergence.** Devices that have received everything and have nothing to send hold the same rows | the actor's state is the only confirmed state |
| **An answer.** Every change is applied, rejected or found gone, and the app is told when a change was not applied | a result for each change of each batch |

A device can **not** rely on:

- **An offline write being accepted.** The actor may refuse it: a
  check of the app's, a column that rejects on a conflict, a row deleted
  in the meantime. A refused write comes back with its reason. It is
  never dropped.
- **What it shows before the answer being the final result.** A device
  shows its own writes as a prediction. It does not know the app's check,
  or how the server resolves a value
  ([Column strategies](/docs/architecture/conflicts#column-strategies)).
- **Holding the latest state.** A device is as fresh as its last
  message. Nothing on a device says "this is current".

## Across sync actors

Nothing. Two actors share no order and no transaction.

- **A change that involves two actors is two changes**, one after the
  other. Between them, one actor has it and the other does not.
- **Getting rows from one actor to another is the app's job**, with
  help from Mofu: delivered at least once, and applied by version, so that
  nothing is lost and nothing is done twice
  ([From one sync actor to another](/docs/architecture/actor-to-actor)).
  The rows arrive after a delay, not immediately.
- **A device that syncs several actors holds each at its own version.**
  No consistent snapshot is promised across them.

So where to draw an actor's boundary is the app's most important choice.
Rows that must change together, or be read as of one moment, belong in
one actor.

## What a device must know

Only what its own work needs. A device records a write, compacts what can
be compacted without loss, sends it, and shows it on top of the confirmed
state. Each of those steps needs to know how a change to a column is
represented, and nothing about how the server will handle it.

That is the **sync contract**: tables, keys, where a row belongs, and
the representation of each column. How a value is resolved, who may
write and what a check corrects belong to the server alone, and may change
without any device knowing
([The sync definition](/docs/architecture/definition)). A central
authority is what lets the contract be this small: devices that merged
among themselves would each need the entire rule.

## Trade-offs

| Trade-off | Reason |
| --- | --- |
| **Devices do not sync with each other.** Two phones in a room with no network share nothing | only the actor confirms |
| **Shared state does not change while the server is unreachable.** Each device continues on its own | the same |
| **No transaction across actors, and no consistent snapshot across them** | each actor decides alone, which is what lets each one sleep, move and be restored independently |
| **The server reads the data** | it checks and resolves what is written ([What it is not](/docs/architecture/local-first#what-it-is-not)) |

What is deliberately left out, and why it stays out, is on
[Non-goals](/docs/project/non-goals).
