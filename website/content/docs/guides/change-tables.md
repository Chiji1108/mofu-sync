---
title: Change a synced table
---

For an app that is already released and needs another column, or one
fewer. At any moment some devices run an older version of the app than
others, so a change is made in an order every version in use can live
with.

> **Proposed API.** Nothing is implemented, so these steps cannot be run
> yet. The code is taken from [the example app](/docs/build) and may change
> before the first release ([Packages](/docs/ecosystem/packages#the-proposed-api)).

## Add a column or a table

1. Add it on the server and deploy. The column is nullable or has a
   default.
2. Add it to the app, raise the app's schema number, and release. The
   app migrates its database as it always has, before it names its
   tables to Mofu.

Nothing else is needed. Older apps neither send the column nor keep it,
and take it when they are updated.

## Remove a column or a table

1. Release an app that no longer uses it. The server still holds it.
2. In that app, drop it inside Mofu's call, which takes the triggers off
   the table and puts them back after:

```ts title="web/src/migrate.ts"
export async function dropPriority() {
  await sync.migrate(async () => {
    await db.run(sql`ALTER TABLE tasks DROP COLUMN priority`)
  })
}
```

3. When the server no longer takes the older apps' schema number, remove
   it on the server.

Outside that call, SQLite drops the column and leaves the trigger that
names it, and every later write to the table fails.

## Rename a column, or change its type

Not in place: some device always holds the old name.

1. Add the new column, as above.
2. Copy the values once, on the server, by a write through Mofu.
3. Remove the old column, as above.

## What cannot be changed

- **The key.** A table that needs another key is a new table.
- **A column into a counter, or back.**

Why each step is as it is:
[Changing the tables later](/docs/architecture/tables#changing-the-tables-later),
[When the app changes its tables](/docs/architecture/device#when-the-app-changes-its-tables).
