---
title: The app's sync actors
---

How an app finds its sync actors again, how one ends, and what must not be
done to one. Sync needs none of this: a sync actor is a Durable Object with
its SQLite, and everything it knows is there.

## The app keeps the list

A Durable Object is found by its name, and Cloudflare gives the code of an app no
list of the names it has used. So an app that must reach every one of its actors keeps
a list itself, in whatever database it has. Two things need one:

- **a projection that is new, or has missed something**: every actor is asked to
  tell of its rows again ([Downstream](/docs/architecture/downstream#beginning-recovering-and-filling-again));
- **whatever the app does to all of them**, such as removing one person everywhere.

An app that does neither needs no list. Mofu keeps none, and reads none: a
list is mostly there already, as the table of the app's groups or workspaces, and the app knows
better than Mofu what belongs in it.

In [the example app](/docs/build) it is a table beside those of sign-in:

```ts title="server/workspaces.ts"
export const workspaces = sqliteTable('workspaces', {
  name: text().primaryKey(),
  live: integer({ mode: 'boolean' }).notNull().default(true),
  // What is still to be asked of it. It stays until the workspace has answered.
  due: text({ enum: ['tellAgain', 'end'] }),
  // When it was asked for. Who was asked for first goes first, and what was asked for again meanwhile is another time.
  dueAt: integer().notNull().default(0),
})

// Listed first: a name with no workspace behind it harms nothing, and a workspace no one has listed is not found again.
export async function makeWorkspace(env: Env, owner: string) {
  const name = `workspaces/${crypto.randomUUID()}`
  await drizzle(env.DB).insert(workspaces).values({ name })
  await env.WORKSPACES.getByName(name).create(owner)
  return name
}
```

Two rules are in it, and they hold for any such list:

- **The name is written before the actor is made.** The two are in different places and cannot be one
  transaction. Stopped in between, the list has a name too many, and an actor that holds nothing answers that
  it has nothing to tell.
- **What is to be asked is noted first, and taken off once it was answered.** A thousand actors are
  more than one call of a Worker can ask. A timer asks some at a time, and may be stopped anywhere.

The actor may be the one to write its name down, when it is first set up. Where the list is
also what a person is shown, as a list of their workspaces, a synced table in each person's own actor is
the better place for that ([From one sync actor to another](/docs/architecture/actor-to-actor)).

## Ending one

`mofu.end()` ends the actor it is called in, for good.

1. The actor stores a mark that it has ended. From here on every device is told *ended*, and stops; the app
   decides what becomes of the rows the device has.
2. Where there is something downstream, the alarm tells it that nothing is left of this actor.
3. Then what the actor stored is deleted, but for the mark.

The mark stays because a Durable Object that was deleted and is reached again is simply made again,
empty. A device that comes back after a year would find an empty actor, and take it for the one it knew. The
mark is a few bytes.

**A name that has ended is not used again.** What replaces it gets a name of its own.

Attachments of an ended actor are deleted with it, after the wait that any released one has
([Attachments](/docs/architecture/attachments#deleting)).

## Do not set one back in time

Cloudflare can set the storage of a Durable Object back to any moment of the last 30 days
([point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)).
It is done by the app's own code, inside the object, with `ctx.storage.onNextSessionRestoreBookmark`; it
never happens by itself. **Version 1 of Mofu does not support it on a sync actor.**

Everything goes back together: the app's tables, the versions and the actor's id. The actor is not told,
and goes on from the earlier version. Nothing outside it went back, so:

| | What goes wrong |
| --- | --- |
| A device that had seen later versions | It keeps rows the actor no longer has, and is never told. The versions it has seen are given out again for other changes, and those it does not ask for |
| A change a device had sent, and the actor had confirmed | It is gone from the actor. The device does not send it again |
| A batch number the actor had taken | It is taken again for another batch, or refused, depending on how far the device had come |
| A projection | It keeps what it holds at a later version, until the actor's versions pass it |
| An attachment | The row may name an object that was deleted since |

None of this shows as an error. Devices only differ from the actor, and from each other, for good.

**To take back a wrong change, make another change**: `mofu.update`, `mofu.insert` and `mofu.delete` write to
synced tables like anyone else, and every device follows. An app that wants to be able to go back to
yesterday keeps what it needs for that itself, such as an export of its tables, or marks rows as deleted
instead of deleting them.

**Where it was done all the same**, the actor is not to be synced with any more. The way out that
we see is to let no device connect to it, copy its rows through Mofu into a new actor under another name, let the
devices go there, end the old one, and delete what the projection has of it. That has not been tried.

### How it may come later

What is missing is one fact that does not go back: a number kept outside the actor, raised before the actor goes
back, that it reads as it starts. With it, an actor that was set back takes another id and every device takes it
whole. That needs a second place that is up whenever an actor starts. Version 1 does without, so that a
Durable Object is all that sync rests on ([Roadmap](/docs/project/roadmap)).

## What Cloudflare gives, as read in December 2026

Read from Cloudflare's pages, not tried.

| What the pages say | What follows |
| --- | --- |
| Storage can be set back to any moment of the last 30 days, by code inside the object, which then restarts it | It is the app's to do or to leave |
| It covers the entire SQLite database, and the key-value data in it. No sign of it is given to the object | The actor cannot know |
| It does not work in local development | That an app does it shows first on Cloudflare |
| An object knows the name it was reached by, when an alarm wakes it too; not where it was reached by an id alone, or the name is longer than 1,024 bytes | Actors are reached by name |
| Deleting everything deletes the alarm too, from a compatibility date of 2026-02-24 | Ending one needs that date, or deletes the alarm itself |

## Not yet known

- How all but the mark is best deleted: `deleteAll` takes everything, and writing the mark again after it is
  a moment in which there is none.
- What a device should do with its rows when its actor has ended, beyond what the app does.
