# Turso

Read: docs.turso.tech/features/embedded-replicas/introduction, and
/sync/usage, /sync/conflict-resolution, /sync/partial, /sync/checkpoint,
/tursodb/cdc.

## The write path

Two systems. Embedded replicas send writes to the primary and do not
write the local file first. Turso Sync reads and writes locally, tracks
local writes in the WAL, and pushes logical statements.

## Confirmed and pending

A pull with unpushed changes rolls the database back to the last synced
state, applies the remote changes, and replays the local ones on top, as
one atomic step. This is rule 1 done for the whole file.

## Conflicts

Last push wins, by arrival at the server. By row or by column: not
covered.

## Deletes and making again

Not covered.

## Partial sync

Experimental, by pages of the file and not by rows.

## What its documents say is hard

Automatic checkpointing is off, so the WAL grows without bound until the
app checkpoints.

## Taken and not taken

- Confirms: roll back, apply, replay.
- Not taken: working at the level of the file. Mofu works on the app's
  rows inside the app's own connection.
