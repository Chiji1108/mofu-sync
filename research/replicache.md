# Replicache

Read: doc.replicache.dev/concepts/how-it-works.

## The write path

- A mutation is a named function of the app's with arguments. It runs at
  once against the local store and is kept as pending.
- The server runs its own version of the same mutation.

## Confirmed and pending

- Confirmed state and pending mutations are kept apart. On each pull the
  client goes back to the confirmed state, applies the patch, and runs
  the pending mutations again on top (a rebase), then shows the result
  at once.
- The client does not learn of confirmation from the push. The pull says
  the last mutation id of this client that the new state includes.
- There is no word for a refused mutation: it simply has no effect.

## Deletes and making again

Not covered by the page read.

## Partial sync

Whatever the app's pull endpoint returns.

## What its documents say is hard

The app writes each mutation twice, and the server must keep each
client's last mutation id in the transaction that applies it.

## What Mofu leaves out because of Durable Objects

Nothing here is particular to them. What Mofu leaves out is the app's
code: its pending changes are column sets, amounts, inserts and deletes
recorded by triggers, so they are applied again in SQL.

## Taken and not taken

- Taken: rule 1 and rule 3 of Confirmed and pending.
- Not taken: mutations as the app's functions; no word for a refusal.
