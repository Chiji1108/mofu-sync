---
title: The app's sync actors
---

This page covers how an app finds its sync actors again, how an actor ends,
and what must not be done to one. Sync needs none of this: a sync actor is a
Durable Object with its SQLite, and everything it knows is stored there.

## The app keeps the list

A Durable Object is found by its name, and Cloudflare gives an app's code no
list of the names it has used. So an app that must reach every one of its actors keeps
a list itself, in whatever database it has. Two things need the list:

- **a projection that is new, or has missed something**: it asks every actor to
  deliver its rows again ([Downstream](/docs/architecture/downstream#beginning-recovering-and-filling-again));
- **anything the app does to all of them**, such as removing one person everywhere.

An app that does neither needs no list. Mofu keeps none and reads none: the
list usually exists already, as the table of the app's groups or workspaces, and the app knows
better than Mofu what belongs in it.

In [the example app](/docs/build) it is a table next to the sign-in tables:

```ts title="server/workspaces.ts"
export const workspaces = sqliteTable('workspaces', {
  id: text().primaryKey(),
  live: integer({ mode: 'boolean' }).notNull().default(true),
})

// Listed first: an id with no workspace behind it harms nothing, and a workspace no one has listed is not found again.
export async function makeWorkspace(env: Env, owner: string) {
  const id = crypto.randomUUID()
  await drizzle(env.DB).insert(workspaces).values({ id })
  await env.WORKSPACES.getByName(id).create(owner)
  return id
}
```

The code follows one rule, and the rule applies to any such list: **the id is written before the actor is made.** The two are in different places and cannot share one
transaction. If the process stops in between, the list has one id too many, and an actor that holds nothing answers that
it has nothing to deliver.

The actor can also be the one to record its id, when it is first set up. Where the list is
also what a person is shown, as a list of their workspaces, a synced table in each person's own actor is
the better place for that ([From one sync actor to another](/docs/architecture/actor-to-actor)).

## Ending one

`destroy()` ends the actor it is called on, permanently.

1. The actor stores a mark that it has ended, and the call returns. From then on every device is told `deleted`, and stops; the app
   decides what happens to the rows on the device ([What stays on the device](/docs/architecture/access#what-stays-on-the-device)).
2. If the actor has a downstream, the alarm delivers the news that nothing is left of this actor.
3. Then everything the actor stored is deleted, except the mark.

The mark stays because a deleted Durable Object that is reached again is simply made again,
empty. A device that came back after a year would find an empty actor, and take it for the one it knew. The
mark is a few bytes.

**An id that has ended is never used again.** Whatever replaces it gets its own id.

Attachments of an ended actor are deleted with it, after the same wait as any released attachment
([Attachments](/docs/architecture/attachments#deleting)).

## Do not set one back in time

Cloudflare can set the storage of a Durable Object back to any moment of the last 30 days
([point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)).
The app's own code does it, inside the object, with `ctx.storage.onNextSessionRestoreBookmark`; it
never happens on its own. **Version 1 of Mofu does not support it on a sync actor.**

Everything goes back together: the app's tables, the versions and the actor's id. The actor is not told,
and continues from the earlier version. Nothing outside it went back, so:

| | What goes wrong |
| --- | --- |
| A device that had seen later versions | It keeps rows the actor no longer has, and is never told. The versions it has seen are assigned again to other changes, and the device does not ask for those |
| A change a device had sent, and the actor had confirmed | It is gone from the actor. The device does not send it again |
| A batch number the actor had taken | It is taken again for another batch, or refused, depending on how far the device had come |
| A projection | It keeps what it holds at a later version, until the actor's versions pass it |
| An attachment | The row may name an object that has since been deleted |

None of this shows up as an error. Devices simply differ from the actor, and from each other, permanently.

**To undo a wrong change, make another change**: `mofu.update`, `mofu.insert` and `mofu.delete` write to
synced tables like any other writer, and every device follows. An app that wants to be able to go back to
yesterday keeps what it needs for that itself, such as an export of its tables, or marks rows as deleted
instead of deleting them.

**If it was done anyway**, the actor must not be synced with any more. The way out that
we see is to let no device connect to it, copy its rows through Mofu into a new actor under another id, send the
devices there, end the old actor, and delete what the projection holds of it. That has not been tried.

### How support may come later

What is missing is one fact that does not go back: a number kept outside the actor, raised before the actor goes
back, that the actor reads as it starts. With it, an actor that was set back takes another id and every device gets
a full resync. That needs a second place that is up whenever an actor starts. Version 1 does without it, so that
sync depends on nothing but a Durable Object ([Roadmap](/docs/project/roadmap)).

## What Cloudflare provides, as documented in December 2026

Read from Cloudflare's documentation, not tested.

| What the documentation says | Consequence |
| --- | --- |
| Storage can be set back to any moment of the last 30 days, by code inside the object, which then restarts it | Whether to do it is up to the app |
| It covers the entire SQLite database, and the key-value data in it. The object is given no sign of it | The actor cannot know |
| It does not work in local development | An app that does it first sees the effect on Cloudflare |
| An object knows the name it was reached by, including when an alarm wakes it; not when it was reached by an id alone, or when the name is longer than 1,024 bytes | Actors are reached by name |
| Deleting everything deletes the alarm too, from a compatibility date of 2026-02-24 | Ending an actor needs that date, or deletes the alarm itself |

## Not yet known

- How best to delete everything but the mark: `deleteAll` removes everything, and writing the mark again afterwards
  leaves a moment with no mark.
- How `destroy()` behaves on Cloudflare. It is built, and its tests end actors in workerd on a local machine; it has not been run on Cloudflare.
