---
title: Consistency model
description: Who decides what, what a device may rely on, and what is given up for it.
---

Mofu Sync is a local-first sync engine. Its architecture is
server-authoritative, one sync actor at a time: local-first by design,
server-authoritative by choice.

- **A device owns its local state and its pending changes.** It reads
  and writes its own SQLite, connected or not, and keeps what it has
  yet to send.
- **A sync actor owns the shared state, and decides how changes are
  taken into it.** It puts them in one order, resolves each, and tells
  every device what it now holds.

Authority is in one place for each actor, and in many places for an
app: every person, group or document that is a sync actor decides for
itself and for nothing else.

Local-first is the way Mofu is designed, not a promise that nothing can
stop it. [What local-first means here](/docs/what-is-mofu-sync#what-local-first-means-here)
says which of its ideals Mofu meets and which it does not.

## Who holds what

| | Holds | Decides |
| --- | --- | --- |
| **A device** | its confirmed copy of each actor it syncs; its outbox | what its app sees meanwhile: the confirmed rows with its own pending changes on top |
| **A sync actor** | the shared rows, their versions, a change log of a recent period | the order of changes; what each comes to; who may connect and write |
| **The control plane** | that an actor exists, which life of it this is, whether it has ended | nothing about data ([The control plane](/docs/architecture/control-plane)) |

A device is not a cache. Its outbox is a record the server cannot make
again, and Mofu's promises about it are as firm as those about the
server's rows ([What always holds](/docs/architecture/invariants)).

The control plane stands beside the actors, not above them. It holds no
row of the app's and takes no part in a change.

## Inside one sync actor

| A device may rely on | How |
| --- | --- |
| **One order.** Every device takes the actor's changes in the order the actor applied them | the actor is one Durable Object, with one thread and one SQLite |
| **A whole moment.** What a device holds as confirmed is what the actor held at one version: every row of the parts it syncs, nothing from later | a cursor, and one line of changes down |
| **Its own writes.** The app reads what it wrote at once, before the server has heard of it | pending changes over confirmed rows |
| **Agreement.** Devices that have taken everything and have nothing to send hold the same rows | the actor's state is the only confirmed state |
| **An answer.** Every change is applied, rejected or found gone, and the app is told when it did not hold | a result for each change of each batch |

What a device may **not** rely on:

- **That an offline write is accepted.** The actor may refuse it: a
  check of the app's, a column that rejects on a conflict, a row deleted
  meanwhile. It is refused with its reason, never dropped.
- **That what it shows before the answer is what will hold.** A device
  shows its own writes as a forecast. It does not know the app's check,
  nor how the server resolves a value
  ([Column strategies](/docs/architecture/conflicts#column-strategies)).
- **That it holds the latest.** A device is as fresh as its last
  message. Nothing on a device says "this is current".

## Across sync actors

Nothing. Two actors share no order and no transaction.

- **A change that concerns two actors is two changes**, one after the
  other. Between them one actor has it and the other does not.
- **Getting rows from one actor to another is the app's work**, with
  help: told at least once, taken from a version, so that nothing is
  lost and nothing is done twice
  ([From one sync actor to another](/docs/architecture/actor-to-actor)).
  It arrives after a while, not at once.
- **A device that syncs several actors holds each at its own version.**
  No moment is promised across them.

So where an actor's edge is drawn is the app's most important choice.
Rows that must change together, or be read as of one moment, belong in
one actor.

## What a device must know

Only what its own work needs. A device records a write, joins what can
be joined without loss, sends it, and shows it over what is confirmed.
Each of those needs to know how a change to a column is represented,
and nothing of what the server will make of it.

That is the **sync contract**: tables, keys, where a row belongs, and
the representation of each column. How a value is resolved, who may
write, what a check corrects are the server's alone, and may change
with no device knowing
([The sync definition](/docs/architecture/definition)). An authority in
the middle is what lets the contract be this small: devices that merged
among themselves would each need the whole of the rule.

## What it costs

| Given up | Because |
| --- | --- |
| **Devices do not sync with each other.** Two phones in a room with no network share nothing | only the actor confirms |
| **Shared state does not move while the server cannot be reached.** Each device goes on alone | the same |
| **No transaction across actors, and no moment across them** | each actor decides alone, which is what lets each sleep, move and be restored alone |
| **The server reads the data** | it checks and resolves what is written ([What it is not](/docs/what-is-mofu-sync#what-it-is-not)) |

What is deliberately left out, and why it stays out, is on
[Non-goals](/docs/non-goals).
