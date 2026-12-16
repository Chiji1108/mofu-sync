---
title: Access control
---

The app writes the rules in plain TypeScript. Mofu calls them at the right
moments and enforces the answer.

- **Connecting.** When a device connects to a sync actor, Mofu asks the app
  whether this identity may, and whether it may write. The app answers from
  its own tables (a `members` table in the same sync actor is the usual
  place). It is asked again before anything the device says is acted on, so
  a member who was removed writes nothing and is given no page from that moment on.
- **Reading is per sync actor.** An identity that may connect receives every
  synced row of the sync actor. What must not be seen by everyone in a sync
  actor belongs in another sync actor.
- **Leaving rows out on the device is for taste, not for keeping.** A chat
  a person muted, a kind of row they asked not to be shown: the rows
  arrive, and the app leaves them out. A row that must not reach someone
  (a line from a person they blocked) is another matter. Hidden on the
  device, it is still there, and every screen, notification, widget and
  older version of the app must leave it out. For readers who see
  different rows as a rule, the answer is another sync actor. For the
  exception, the app's check says when a row is made whom it is kept
  from, and the sync actor never sends it to them
  ([Rows that exclude someone](/docs/architecture/placement#rows-that-exclude-someone)).
- **Writing.** For each change, Mofu calls the table's check with the
  identity, the change and the current row. The check accepts, rejects, or
  accepts with corrected values (a name cut to its limit). The rule for
  changes that met ([Column strategies](/docs/architecture/conflicts#column-strategies)) is applied first, so the check sees the
  change as it would be written. Because it runs
  for every change, a member who lost the right to write is refused from
  that moment on.
- **A rejected change is not applied.** The device that sent it is told, and
  given the server's value so it can restore its copy.
The checks run inside the transaction that applies the change, so they are
ordinary synchronous functions over the sync actor's own tables. A rule that
needs the network is settled before the device connects, or kept in a table.

## What is Mofu's, and what is the app's

| Mofu | The app |
| --- | --- |
| asks, and enforces the answer | says who may connect, and who may write |
| tells a device what the server said, apart from being offline | says what the person is shown of it |
| stops sending to whoever may not stay, from the moment the app says their access changed | says it: `recheck` |
| keeps rows, changes and files on the device, and sends nothing of one account's as another's | says what stays there and what is removed |

Nobody can take back what a device already holds. One that
never connects again keeps it, and an app must not count on anything else.

## When what someone may do changes

```ts title="server/workspace.ts"
this.mofu.transaction(() => {
  if (roleOf(db, userId)) this.mofu.delete(members, { userId })
  this.mofu.recheck(userId)
})
```

`recheck` has Mofu ask `connect` again for each of that person's connections. Whoever may not stay is
told so and closed.

- **Say it in the transaction that makes the change.** It is then done where that
  commits, before anything of it is sent, and not at all where it does not. If
  the actor stops between the two, its sockets are gone with it, and whoever connects again is asked about.
- **Left out, the person goes on being sent what others write**, until their
  connection ends. It may stay open for days: an actor's sleep does not close it, and there is no limit.
  Mofu does not look again by itself from time to time, and nothing warns of it. Only
  what they write, and the pages they ask for, are refused.
- **Where access is kept outside the actor** (in D1, say), the change and the
  recheck are two steps that can fail apart. The app calls the actor until the call has succeeded.

A change of role needs it too, where `connect` answers by it: whoever may now only read is welcome as before,
and what they write is refused at once, with or without it.

## Let in again

Someone removed and then invited again may have a device that was offline all the while, with changes it has not
sent. They were written as the member they were. Whether they should now be sent is not for Mofu to guess, so the
app may name the **membership** as it answers:

```ts title="server/workspace.ts"
connect: (identity, db) => {
  const member = db.select({ since: arrival(members) }).from(members).where(eq(members.userId, identity)).get()
  return member ? { access: 'write', membership: String(member.since) } : null
},
```

Under another membership than before, the device is handed back what it had not sent, through `outcomes` as `reset`,
and takes the actor whole. What had been applied before they were removed is answered as it was. Any text that stays the same while the person stays in,
and is another when they are let in again, will do. The `arrival` of their
row is one: a change of role leaves it, and a row made again has another.

Without a membership, what they had not sent is sent.

## What a device is told

| Status | What the server said | What an app does |
| --- | --- | --- |
| `offline` | nothing | nothing: Mofu tries again |
| `unauthenticated` | nobody is signed in, or it is not who the database belongs to | has them sign in, then calls `connect()` |
| `refused` | this person may not connect | says so, and offers to remove the rows (`letGo()`) |
| `ended` | the actor is no more | the same |

On the last three Mofu stops, and keeps everything: what is there may be the person's only copy of what they wrote.
It goes on when the app calls `connect()`.

That a person may not connect is not said where a request merely fails: a proxy's 403, a Worker that throws and
a network that is gone are all `offline`.

There is no policy language and no engine that walks relations. A rule is a
function, so it can say anything and is tested like any other code.
