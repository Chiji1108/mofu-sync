---
title: Access control
---

The app writes the rules in plain TypeScript. Mofu calls them at the right
moments and enforces the answer.

- **Connecting.** When a device connects to a sync actor, Mofu asks the app
  whether this identity may, and whether it may write. The app answers from
  its own tables (a `members` table in the same sync actor is the usual
  place).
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
- **Turning someone away.** The app can tell Mofu to close an identity's
  sockets (a member was removed). Nothing more is sent to them. What their
  device already holds stays there until the app on it lets go of the actor
  ([Holding many, connected to some](/docs/architecture/device#holding-many-connected-to-some));
  Mofu cannot take it back, and an app must not count on it.

The checks run inside the transaction that applies the change, so they are
ordinary synchronous functions over the sync actor's own tables. A rule that
needs the network is settled before the device connects, or kept in a table.

There is no policy language and no engine that walks relations. A rule is a
function, so it can say anything and is tested like any other code.
