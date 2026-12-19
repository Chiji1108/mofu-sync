---
title: Access control
---

The app writes its access rules in plain TypeScript. Mofu calls them at the
right moments and enforces the result.

- **Connecting.** Anyone with a row in one of the app's tables may connect,
  or a function of the app decides: whether this identity may connect, and
  whether it may write. Mofu asks again before it acts on anything the device
  sends, so a removed member writes nothing and gets no page from that moment on.
- **Reading is per sync actor.** An identity that may connect receives every
  synced row of the sync actor. Rows that not everyone in a sync actor may
  see belong in another sync actor.
- **Filtering rows on the device is for preference, not for protection.** A
  chat the user muted, a kind of row they asked not to be shown: the rows
  arrive, and the app leaves them out. A row that must not reach someone
  (a line from a person they blocked) is different. Hidden on the
  device, it is still there, and every screen, notification, widget and
  older version of the app must leave it out. For readers who see
  different rows as a rule, the answer is another sync actor. For the
  exception, the app's check says, when the row is made, whom it is hidden
  from, and the sync actor never sends it to them
  ([Rows that exclude someone](/docs/architecture/placement#rows-that-exclude-someone)).
- **Writing.** For every synced table the app says who may write to it: `anyone` who may write to
  the actor; the `server` alone; or a check. Mofu calls a check for each change with the
  identity, the change and the current row. The check accepts, rejects, or
  accepts with corrected values (a name cut to its limit). The column's rule for
  conflicting changes ([Column strategies](/docs/architecture/conflicts#column-strategies)) is applied first, so the check sees the
  change as it would be written. Because the check runs
  for every change, a member who lost the right to write is refused from
  that moment on.
- **A rejected change is not applied.** The device that sent it is told, and
  receives the server's value so it can restore its copy.

Checks run inside the transaction that applies the change, so they are
ordinary synchronous functions over the sync actor's own tables. A rule that
needs the network is resolved before the device connects, or stored in a table.

## What Mofu does and what the app does

| Mofu | The app |
| --- | --- |
| asks, and enforces the answer | decides who may connect, and who may write |
| tells a device what the server said, as distinct from being offline | decides what the user is shown about it |
| closes the connections of anyone who may not stay, once their access has changed | decides where that change is recorded: a table of members, or `recheckAccess` |
| keeps rows, changes and files on the device, and sends nothing of one identity's as another's | decides what stays there and what is removed |

## Who may connect

```ts title="server/workspace.ts"
// Whoever has a row in `members`, for as long as it is there.
connect: memberOf(members.userId),
```

`memberOf` covers the usual case, where membership is a synced table of the same actor. Anyone with a row may read and write.

Anything else is a function that returns `'write'`, `'read'` or null:

```ts title="server/person.ts"
connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
```

## When what someone may do changes

**With `memberOf` there is nothing more to do.** Deleting a row closes that person's connections when the transaction
commits, before anything more is sent to them.

**With a function, the app has to say so**: `this.mofu.recheckAccess(identity)`. Mofu then calls `connect` again for each of that person's
connections, and anyone who may not stay is told so and disconnected.

- **Call it in the transaction that makes the change.** The recheck then runs when that transaction
  commits, before anything from it is sent, and does not run if the transaction does not commit. If
  the actor stops between the two, its sockets are gone with it, and anyone who connects again is checked.
- **If the app leaves it out, the person keeps receiving what others write**, until their
  connection ends. The connection may stay open for days: an actor's sleep does not close it, and there is no limit.
  Mofu does not recheck periodically on its own, and nothing warns about this. Only
  what they write, and the pages they ask for, are refused.
- **Where access is stored outside the actor** (in D1, say), the change and the
  recheck are two steps that can fail independently. The app calls the actor until the call has succeeded.

A role change needs the recheck too, where the function's answer depends on the role. Someone who may now only read may stay connected as before,
and their writes are refused immediately, with or without the recheck.

## Let in again

Someone who was removed and then invited again may have a device that was offline the whole time, with changes it has not
sent. Those changes were written under the old membership, and are not sent under the new one.

With `memberOf`, a row deleted and made again is a different **membership**. A device that connects under a different membership than before
gets its unsent changes back, through `onFailedChange` as `notSent`,
and gets a full resync of the actor. Changes that had been applied before the removal are answered as they were. A role change
leaves the membership unchanged.

A function of the app names no membership: the unsent changes are sent once the person is let in.

## What a device is told

On the device, an actor's `connection` reports it:

| `connection` | What the server said | What the app does |
| --- | --- | --- |
| `offline` | nothing | nothing: Mofu retries |
| `unauthenticated` | no one is signed in, or the signed-in identity is not the one the database belongs to | signs the user in, then calls `retry()` |
| `noAccess` | this person may not connect | says so, and offers to remove the rows (`removeFromDevice()`) |
| `deleted` | the actor no longer exists | the same |

For the last three, Mofu stops retrying on its own. Anything waiting on the actor at that point, a page being loaded or `waitForPendingWrites`,
fails with `UnavailableError`, whose `reason` is the same word.

A request that merely fails never means that a person may not connect: a proxy's 403, a Worker that throws and
a lost network are all `offline`.

## What stays on the device

When access is revoked, **nothing is removed from the device**. What is there may be the person's only copy of what they wrote.

- The rows stay in the app's tables, and can be read and written. Nothing more arrives.
- Changes are kept, and not sent.
- This lasts until the app calls `retry()`, which tries again, or `removeFromDevice()`, which removes the rows, the changes and the
  files from this device ([On the device](/docs/architecture/device#holding-many-connected-to-some)).

An app that must not leave the rows there removes them itself when it sees `noAccess`.

No one can take back what a device already holds. A device that
never connects again keeps it, and an app must not rely on anything else.

There is no policy language and no engine that walks relations. A rule is a
function, so it can express anything and is tested like any other code.
