# PowerSync

Read: docs.powersync.com/architecture/consistency.

## The write path

A local write goes into the SQLite database and into an upload queue.
The app's own backend applies it to the source database.

## Confirmed and pending

- Downloaded data is kept in its own tables. The client moves to a new
  checkpoint only when the upload queue is empty, so it never has to mix
  downloaded data with pending changes.
- A change that keeps failing to upload holds back everything newer.

## Deletes and making again, partial sync

Not covered by the page read.

## What its documents say is hard

The blocked queue above, stated plainly.

## Taken and not taken

- Taken: nothing new; that received data may live apart from what the
  app sees is confirmed as a workable shape.
- Not taken: holding back. A device that is offline and still being
  edited would see nothing of anyone else's.
