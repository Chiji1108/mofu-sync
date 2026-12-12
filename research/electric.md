# Electric

Read: electric.ax/docs/guides/writes, /guides/shapes, /api/http,
/guides/auth, /guides/troubleshooting (electric-sql.com redirects there).

## The write path

Electric syncs reads only. Writes go through the app's own API, and the
guide gives four patterns, from "the UI waits for the server" to a
local database with an unchanging synced table, a shadow table of local
writes, a view over both, and triggers that record changes.

## Confirmed and pending

The app matches its own write in the incoming stream and then drops the
pending one. Synced rows are the base and pending ones are laid over
them when read.

## Deletes and making again

A delete carries the key (or the whole row, by setting). How long a
delete is remembered and what happens to a key made again: not covered.

## Partial sync

A shape: one table, a where clause, columns. Rows enter and leave a
shape as they change.

## What its documents say is hard

- Shapes are single table and cannot be changed once started.
- An invalidated shape is thrown away and fetched again.
- In the fullest write pattern, what to roll back on a refusal is hard to
  reconstruct, and the simple answer is to drop all local state.

## What Mofu leaves out because of Durable Objects

Working out which shapes a changed row enters and leaves. A row's place
in Mofu does not change.

## Taken and not taken

- Confirms: confirmation by seeing one's own write in the stream; an
  unchanging confirmed table with local writes laid over it.
- Not taken: where clauses over columns that change; leaving the write
  path to the app.
