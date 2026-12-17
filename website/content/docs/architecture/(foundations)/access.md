---
title: Access control
---

The app writes the rules in plain TypeScript. Mofu calls them at the right
moments and enforces the answer.

- **Connecting.** Whoever has a row in a table of the app's may connect, or
  a function of the app's answers: whether this identity may, and whether it
  may write. It is asked again before anything the device says is acted on, so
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
  exception, the app's check says when a row is made whom it is hidden
  from, and the sync actor never sends it to them
  ([Rows that exclude someone](/docs/architecture/placement#rows-that-exclude-someone)).
- **Writing.** For every synced table the app says who may write it: `anyone` who may write to
  the actor; the `server` alone; or a check. A check is called for each change with the
  identity, the change and the current row, and accepts, rejects, or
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
| ends the connections of whoever may not stay, once their access has changed | says where that is written: a table of members, or `recheckAccess` |
| keeps rows, changes and files on the device, and sends nothing of one identity's as another's | says what stays there and what is removed |

## Who may connect

```ts title="server/workspace.ts"
// Whoever has a row in `members`, for as long as it is there.
connect: memberOf(members.userId),
```

`memberOf` is for the usual case, where who is in is a synced table of the same actor. Whoever has a row may read and write.

Anything else is a function, which answers `'write'`, `'read'` or null:

```ts title="server/person.ts"
connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
```

## When what someone may do changes

**With `memberOf` there is nothing more to say.** A row deleted ends that person's connections where the transaction
commits, before anything more is sent to them.

**With a function, the app says it**: `this.mofu.recheckAccess(identity)`. Mofu then asks `connect` again for each of that person's
connections, and whoever may not stay is told so and closed.

- **Say it in the transaction that makes the change.** It is then done where that
  commits, before anything of it is sent, and not at all where it does not. If
  the actor stops between the two, its sockets are gone with it, and whoever connects again is asked about.
- **Left out, the person goes on being sent what others write**, until their
  connection ends. It may stay open for days: an actor's sleep does not close it, and there is no limit.
  Mofu does not look again by itself from time to time, and nothing warns of it. Only
  what they write, and the pages they ask for, are refused.
- **Where access is kept outside the actor** (in D1, say), the change and the
  recheck are two steps that can fail apart. The app calls the actor until the call has succeeded.

A change of role needs it too, where the function answers by it: whoever may now only read is welcome as before,
and what they write is refused at once, with or without it.

## Let in again

Someone removed and then invited again may have a device that was offline all the while, with changes it has not
sent. They were written as the member they were, and are not sent as the new one.

With `memberOf`, a row deleted and made again is another **membership**. Under another membership than before, the device
is handed back what it had not sent, through `onFailedChange` as `notSent`,
and takes the actor whole. What had been applied before they were removed is answered as it was. A change of role
leaves the membership as it is.

A function of the app's names no membership: what they had not sent is sent, once they are let in.

## What a device is told

An actor's `connection` on the device says it:

| `connection` | What the server said | What an app does |
| --- | --- | --- |
| `offline` | nothing | nothing: Mofu tries again |
| `unauthenticated` | nobody is signed in, or it is not who the database belongs to | has them sign in, then calls `retry()` |
| `noAccess` | this person may not connect | says so, and offers to remove the rows (`removeFromDevice()`) |
| `deleted` | the actor is no more | the same |

On the last three Mofu stops trying by itself. Whatever waits for the actor then, a page being loaded or `waitForPendingWrites`,
fails with `UnavailableError`, whose `reason` is the same word.

That a person may not connect is not said where a request merely fails: a proxy's 403, a Worker that throws and
a network that is gone are all `offline`.

## What stays on the device

When access is revoked, **nothing is removed from the device**. What is there may be the person's only copy of what they wrote.

- The rows stay in the app's tables, and can be read and written. Nothing more arrives.
- Changes are kept, and not sent.
- It stays so until the app calls `retry()`, which tries again, or `removeFromDevice()`, which takes the rows, the changes and the
  files off this device ([On the device](/docs/architecture/device#holding-many-connected-to-some)).

An app that must not leave the rows there removes them itself when it sees `noAccess`.

Nobody can take back what a device already holds. One that
never connects again keeps it, and an app must not count on anything else.

There is no policy language and no engine that walks relations. A rule is a
function, so it can say anything and is tested like any other code.
