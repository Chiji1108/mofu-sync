---
title: The control plane
---

A few facts about each sync actor that are kept outside it: that it
exists, which life of it this is, and whether it has ended. This page is
a design; the first of the three is in [the protocol](/docs/spec/actor-state)
and in the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked).

## Why anything is kept outside

A sync actor holds everything it knows in its own storage. A Durable
Object can restore that storage to an earlier moment, and when
it does, everything goes back together: the tables, the versions, and the
actor's id. Nothing tells the actor's code that it happened.

So an actor cannot know that it was restored. It would go on under the
same id, hand out versions it had already handed out for other changes,
and a device whose cursor it then passed would be sent what follows a
history it never had. No rule inside the actor can close that, because
whatever the rule kept would go back too.

The same holds for an actor that is deleted. A deleted Durable Object
that is reached again is simply made again, empty.

These are the facts to keep outside. They are few, they change rarely,
and they are one thing, not three.

## What is kept

One row for each sync actor:

| | |
| --- | --- |
| **name** | what the app reaches the actor by |
| **epoch** | a number that only rises. 0 at first; raised each time the actor is restored |
| **restored at** | when the epoch was last raised. What is kept outside the actor and must outlast a restore is counted from it ([Attachments](/docs/architecture/attachments#deleting)) |
| **state** | live, or ended |

That is the registry (the rows), the epoch, and the lifecycle (the
state).

## The epoch

One thing must hold, and everything that is kept of an actor outside it rests on
it:

> **One epoch has one history.** Under one epoch an actor's version never goes
> back, so an epoch and a version together name one moment of it.

Two rules make it so.

- **An actor reads its epoch once, as it starts, before anything else, and
  keeps it for as long as it runs.** It starts for the first time, after sleep,
  when it was moved, and after it was restored. It reads for itself and is told
  by no one: what a Worker had read before a restore could reach the
  actor after it.
- **The actor raises its epoch itself, and then goes back.** It raises it
  outside, asks its storage to go back at the next start, and stops. The
  epoch is raised first, so an actor that went back always starts under an epoch it
  has not had.

What follows from them:

- **An epoch greater than the one the actor remembers means it was put
  back.** It keeps the new epoch, takes a new id and closes every socket the
  host kept open. Nothing else is needed: an actor with another id is one its
  devices take whole
  ([welcome, incompatible or refused](/docs/spec/connecting#welcome-incompatible-or-refused)), and one
  a reader downstream takes whole.
- **What an actor says between raising its epoch and stopping, it says
  under the old one**, which is true. No state *being restored* is needed, and
  no lock. The actor does hold back other requests meanwhile, so that no change is
  accepted only to be taken back; nothing above depends on it.
- **Stopped halfway, nothing is wrong.** Where the epoch was raised and the
  storage did not go back, the actor starts as another with the same rows. Its devices
  take it whole for nothing, and what they had not sent is handed to the app. Restoring it again raises
  the epoch again.
- **An actor that cannot read its epoch does not start.** One that runs
  goes on. One that sleeps wakes when the control plane can be
  reached; until then its devices keep their changes and try again.

### Whether it went back

An actor that stops cannot answer, and a raised epoch does not prove that
the storage went back. So `restore` looks:

1. Before it goes back, the actor writes a mark in its own database, the epoch
   it has just raised, and waits until that is stored.
2. After it has started again, it is asked for the mark.

The mark was written after the moment gone back to. Where it is still there, the
storage did not go back, and `restore` throws. Where it is gone, or is of an earlier
attempt, it did.

## The registry

- **The row is made by the actor, when it first starts.** Its name is the one it was
  reached by, so an actor is always reached by name. Made twice, it is one row.
- **A reader that is new reads the registry** to learn which actors there
  are, and takes each whole
  ([Two kinds of reader](/docs/architecture/downstream#two-kinds-of-reader)).
  The stream cannot tell it of an actor that has been quiet for longer
  than the stream keeps records.

## Ending an actor

- **Mofu's call to end an actor** marks it ended outside, delivers an
  *ended* record downstream, and then deletes the actor's storage. In that order: an
  actor marked ended whose storage is still there deletes it when it
  next starts.
- **An ended actor that is reached reads that it ended, and refuses**, with that as the
  reason, and the app decides what the device does with the rows it has.
- **Making it again under the same name** is a new life: the row goes
  back to live with the epoch raised.

## In the app

Each sync actor is given the control plane with its other options
([On the server](/docs/architecture/server)). The Worker in front of it does not read it.
What an operator does to an actor is three calls: restore it, end it,
list them. They are shown, with what to watch for, in
[Restore a sync actor, end it, or list them](/docs/guides/restore-a-sync-actor).

## Where it is kept

- **In D1, by default** (`@mofu-sync/d1`). One row read each time
  an actor starts; a row written when it first starts, is restored or
  ended. An actor whose devices are quiet sleeps and starts again at the next message, so
  that message waits for the read. One that is busy does not sleep.
- **It is part of every deployment.** There is no way of running Mofu
  without it: one way to run means one way to restore an actor, to list
  the actors and to end one, and every other page can count on those.
- **The place is D1 because that is what the host has.** What is asked of
  it is small (read a row, make a row, raise an epoch), so a binding for
  another host would name another place.

## What can go wrong here

| What happens | What follows |
| --- | --- |
| The epoch is raised and the actor does not go back | `restore` throws. The actor goes on under its old epoch until it next starts, and then takes a new id for nothing; devices take the actor whole once |
| The actor goes back, and whoever asked for it does not hear so | It is restored. Asked again, it is restored again |
| The control plane cannot be reached | An actor that runs goes on, its sockets too. One that sleeps does not start, and its devices wait |
| The row is made twice, or an epoch raised twice | The same as once, or one full resync more |
| The control plane is itself restored | **Not covered.** An epoch already used may be given again, and then a restored actor passes unseen; actors made since have no row until they next start. Raising every epoch by one does not mend it: 7 that went back to 3 becomes 4, which was used |
| An actor is marked ended and its storage is not deleted | Deleted when next reached |

## What this does not settle

- **The control plane's own database set back.** Nothing outside it knows which
  epochs were used, and keeping that would need another like it. It is best a
  database of its own, so that no other reason to restore it comes up.
- **An actor restored by another way than Mofu's.** Its epoch is not raised.
- **A device's database set back or copied.** Mofu takes for granted
  that it is not, and a device that finds it was stops ([What can go wrong](/docs/architecture/failure-model#taken-for-granted)).

## What Cloudflare gives, as read in December 2026

Read from Cloudflare's pages, not tried.

| | What the pages say | What follows |
| --- | --- | --- |
| Durable Objects | Storage can be restored to any moment of the last 30 days, by code inside the object, which then restarts it | The restore is Mofu's call to make, so it can raise the epoch first |
| Durable Objects | It covers "the entire SQLite database contents", the key-value data with it | Nothing inside the actor outlives it |
| Durable Objects | No sign is given to the object that it was restored | The epoch must come from outside |
| Durable Objects | The constructor runs at every start, after hibernation too, and can hold back every event until it is done, for 30 seconds at most | The epoch is read there, before anything is answered |
| Durable Objects | An object knows the name it was reached by, when an alarm wakes it too; not where it was reached by an id alone, or the name is longer than 1,024 bytes | It can find its own row; actors are reached by name |
| Durable Objects | Restoring is asked for, and done at the next start; the code stops the object to bring that about, and cannot answer after | Whether it went back is asked of the actor that starts |
| Durable Objects | Restoring does not work in local development | It must be tried on Cloudflare |
| Durable Objects | Deleting everything deletes the alarm too, from a compatibility date of 2026-02-24 | Ending an actor needs that date, or deletes the alarm itself |
| D1 | Rows read cost $0.001 a million beyond 25 billion a month; rows written $1 a million beyond 50 million | A row read for each connection is next to nothing |
| D1 | The whole database can be restored to a minute of the last 30 days | The control plane can itself go back; see above |
| D1 | A read from a replica "may be arbitrarily out of date" | The epoch is read from the primary |

## Not yet known

Of restoring, to be tried on Cloudflare; none of it can be tried locally:

- Whether the mark written before going back is always gone after.
- What becomes of a request, an alarm and a call downstream that are under way when the
  object is stopped.
- Whether sockets outlive the start at which the storage goes back. The actor closes them if they do.
- How long the first message after sleep waits for the epoch.
- Whether an alarm set before the moment gone back to is set again.
- What a device should do with its rows when its actor has ended.
