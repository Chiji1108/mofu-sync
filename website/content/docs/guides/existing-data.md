---
title: Turn sync on where there is already data
---

For an app that gains sync after its users have data, or a person who
signs in on a second device that already has some.

> **Proposed API.** Nothing is implemented, so these steps cannot be run
> yet. The code is taken from [the example app](/docs/build) and may change
> before the first release ([Packages](/docs/ecosystem/packages#the-proposed-api)).

Rows that were in a table before Mofu's triggers are not in its log, and
would never be sent. So the app says, for each table, what becomes of
them when the table is first joined to a sync actor.

1. **Decide for each table.** `keep` if the rows on the device are the
   person's and must reach their other devices. `replace` if the server
   is right and the device's rows are a stale copy.
2. **Say so where the table is named**, with `existing: 'keep'` or
   `existing: 'replace'` beside the table's other options
   ([Tables](/docs/architecture/tables#telling-mofu-and-the-check)).
   Mofu does neither without being told.
3. **Open the sync actor.** With `keep`, every row already there goes
   into the log as an insert and is sent; where the server has a row
   with the same key, the two meet as any two changes do
   ([Conflict resolution](/docs/architecture/conflicts)). With
   `replace`, the rows are removed and the server's are taken.

## What to watch for

- **Keys.** Two devices that each made "the same" row offline with
  different keys have made two rows. `keep` sends both.
- **`replace` deletes on the device only.** Nothing is deleted on the
  server.
- **It is asked once**, when the table first joins that sync actor. It
  does not run again on a later start.

Why it works this way:
[Turning sync on where there is already data](/docs/architecture/device#turning-sync-on-where-there-is-already-data).
