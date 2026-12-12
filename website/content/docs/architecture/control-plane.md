---
title: The control plane
---

A few facts about each sync actor that are kept outside it: that it
exists, which life of it this is, and whether it has ended. This page is
a design; the first of the three is in [the protocol](/docs/spec/actor-state)
and in the [model](/docs/architecture/confirmed-and-pending#how-it-is-checked).

## Why anything is kept outside

A sync actor holds everything it knows in its own storage. A Durable
Object can put that storage back as it was at an earlier moment, and when
it does, everything goes back together: the tables, the versions, and the
actor's id. Nothing tells the actor's code that it happened.

So an actor cannot know that it was put back. It would go on under the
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
| **epoch** | a number that only rises. 0 at first; raised each time the actor is put back from a copy |
| **state** | live, or ended |

That is the registry (the rows), the epoch, and the lifecycle (the
state).

## The epoch

- **It is raised before the actor is put back, never after.** Mofu's call
  to restore an actor raises the epoch outside, and only then asks the
  Durable Object to go back. If it stops between the two, the epoch has
  risen for nothing: the actor takes a new id and its devices take it
  whole once. The other order would leave a restored actor that nobody
  knows was restored.
- **The actor is told its epoch before it sends anything out.** By the
  app's Worker with every connection, which reads the row as it routes
  the request; and by asking, in the actor's own alarm, before it hands
  entries on ([Downstream](/docs/architecture/downstream)).
- **An epoch greater than the one the actor remembers means it was put
  back.** It keeps the new epoch and takes a new id. Nothing else is
  needed: an actor with another id is one its devices take whole
  ([welcome or refuse](/docs/spec/connecting#welcome-or-refuse)), and one
  a reader downstream takes whole.
- **A connection that cannot learn the epoch is not made.** The Worker
  turns it away and the device tries again. Sockets already open go on:
  an actor that was put back has none.
- **A write of the app's on the server needs no epoch.** It is applied to
  the tables as they are. What matters is that the actor knows its epoch
  before anyone outside hears of the write.

## The registry

- **The row is made when the actor is first reached**, by the Worker that
  routes to it. Made twice, it is one row.
- **A reader that is new reads the registry** to learn which actors there
  are, and takes each whole
  ([Two kinds of reader](/docs/architecture/downstream#two-kinds-of-reader)).
  The stream cannot tell it of an actor that has been quiet for longer
  than the stream keeps records.

## Ending an actor

- **Mofu's call to end an actor** marks it ended outside, hands on an
  *ended* record, and then deletes the actor's storage. In that order: an
  actor marked ended whose storage is still there is deleted when it is
  next reached.
- **A connection to an ended actor is turned away**, with that as the
  reason, and the app decides what the device does with the rows it has.
- **Making it again under the same name** is a new life: the row goes
  back to live with the epoch raised.

## In the app

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

The Worker that routes a device to its actor names the control plane
([In front of it, a Worker](/docs/architecture/server#in-front-of-it-a-worker)).
What an operator does to an actor is three calls.

```ts title="server/admin.ts"
export async function putBack(env: Env, workspace: string, to: Date) {
  // The epoch is raised first, then the actor goes back; every device takes it whole.
  await restore({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL), to })
}

export async function close(env: Env, workspace: string) {
  // Marked ended, said downstream, and only then deleted.
  await end({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL) })
}

export async function live(env: Env) {
  return (await actors(d1(env.CONTROL))).filter((a) => a.state === 'live')
}
```

## Where it is kept

- **In D1, by default** (`@mofu-sync/d1`). One row read for each
  connection; a row written when an actor is first reached, put back or
  ended. Sockets sleep and stay open for long, so connections are few
  beside changes.
- **It is part of every deployment.** There is no way of running Mofu
  without it: one way to run means one way to put an actor back, to list
  the actors and to end one, and every other page can count on those.
- **The place is D1 because that is what the host has.** What is asked of
  it is small (read a row, make a row, raise an epoch), so a binding for
  another host would name another place.

## What can go wrong here

| What happens | What follows |
| --- | --- |
| The epoch is raised and the actor is not put back | A new id for nothing; devices take the actor whole once |
| The actor is put back and the call that tells it its epoch is lost | The next connection or alarm tells it |
| The control plane cannot be reached | New connections wait. Open sockets, pushes and changes go on |
| The row is made twice, or an epoch raised twice | The same as once, or one restart more |
| The control plane is itself put back from a copy | Epochs may be lower than actors remember. After such a restore every epoch is raised, in one statement. Not done, a restored actor can pass unseen |
| An actor is marked ended and its storage is not deleted | Deleted when next reached |

## What this does not settle

- **A device's database put back from a copy.** That is settled by the
  numbers of its batches, inside the protocol
  ([The in-flight batch](/docs/spec/connecting#the-in-flight-batch)).
- **Two devices running one copy of a database.** Not defended against
  ([What can go wrong](/docs/architecture/failure-model)).

## What Cloudflare gives, as read in December 2026

Read from Cloudflare's pages, not tried.

| | What the pages say | What follows |
| --- | --- | --- |
| Durable Objects | Storage can be put back to any moment of the last 30 days, by code inside the object, which then restarts it | The restore is Mofu's call to make, so it can raise the epoch first |
| Durable Objects | It covers "the entire SQLite database contents", the key-value data with it | Nothing inside the actor outlives it |
| Durable Objects | No sign is given to the object that it was put back | The epoch must come from outside |
| Durable Objects | Deleting everything deletes the alarm too, from a compatibility date of 2026-02-24 | Ending an actor needs that date, or deletes the alarm itself |
| D1 | Rows read cost $0.001 a million beyond 25 billion a month; rows written $1 a million beyond 50 million | A row read for each connection is next to nothing |
| D1 | The whole database can be put back to a minute of the last 30 days | The control plane can itself go back; see above |
| D1 | A read from a replica "may be arbitrarily out of date" | The epoch is read from the primary |

## Not yet known

- Whether every socket of a Durable Object is closed when it restarts to
  be put back. The design rests on it: a restored actor is told its epoch
  by the next connection.
- Whether an alarm set before the moment gone back to is set again.
- What a device should do with its rows when its actor has ended.
