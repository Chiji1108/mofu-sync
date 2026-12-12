# Triplit

Read: the docs sources in github.com/aspen-cloud/triplit
(`packages/docs/src/pages`: faq, offline-mode, client/sync-engine,
storage, delete, insert, subscribe, event-listeners, options). The site
itself returned nothing, and much is not covered.

## The write path

Applied optimistically to a local cache and put in an outbox, which is
in memory unless the app chooses IndexedDB.

## Confirmed and pending

A query can ask for pending, confirmed or all. Callbacks tell of a
write's success or failure; a failed write stays in the outbox until the
app clears it or writes again. How incoming changes meet pending ones is
not covered.

## Conflicts

By attribute, last writer wins by Lamport timestamps.

## Deletes and making again

Not covered.

## Partial sync

The queries the client subscribes to, as far as it is allowed.

## Taken and not taken

- Worth keeping in mind for the client API: asking for confirmed rows
  only.
- Not taken: timestamps of the client's deciding order.
