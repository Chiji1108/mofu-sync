# WatermelonDB

Read: watermelondb.dev/docs/Sync/Intro, /Frontend, /Backend,
/Limitations, /FAQ, and /Implementation/SyncImpl.

## The write path

Applied to the local table at once. Each row carries `_status` (synced,
created, updated, deleted) and a list of changed columns. There is no
outbox.

## Confirmed and pending

- Sync is a pull and then a push. A successful push marks rows synced;
  a row edited again during the push stays pending.
- A server change to a row with local changes: the server's row is
  taken, and the locally changed columns are put back on top.

## Conflicts

By column, decided on the client, the client's column winning. If the
server changed a row since the last pull, the whole push fails and the
client pulls again.

## Deletes and making again

- A push carries deleted ids only. The server keeps a flag or a table of
  deleted ids; for how long is not covered.
- A create for an id that exists is an update. A remote create for an id
  deleted locally brings it back.

## Partial sync

None declared. The pull returns everything the user may see; gaining
access is a create and losing it a delete.

## What its documents say is hard

- A push fails whenever the server moved between pull and push.
- What was pushed is pulled again.
- Sync must not run twice at once, and the push must be one transaction.

## What Mofu leaves out because of Durable Objects

The pull-then-push round and its failure when the server moved: the
actor orders a batch against whatever it holds, in one transaction.

## Taken and not taken

- Confirms: an insert that finds the row is an update.
- Not taken: marks on the app's rows (Mofu adds no column); the client
  deciding conflicts.
