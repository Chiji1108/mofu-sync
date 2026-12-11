---
title: Partial sync
---

By default a device holds every row of a synced table. For a table that
only grows (the lines of a chat, a feed, a log people read) the app marks
it **paged**, on the server and where it names the table on the device:

- **A device holds the newest rows, and older ones as it asks.** After time
  away it is sent the newest page and the changes to the rows it already
  holds, not everything that came meanwhile. The rest comes a page at a
  time when the app asks: before these, after these, around this row.
- **Pages are cut in the order rows reached the server.** The server
  already numbers every row by when it was made there, so the app adds no
  column. A new row is always the newest, so a page once held stays whole:
  nothing later lands inside it. The app sorts and shows the rows by any
  column it likes; only where the pages are cut is fixed.
- **Everything else is the same**: writing, the rule for each column,
  counters, deletes. A device writes to the rows it holds.
- **Starting over is cheap.** A device that must take the sync actor again
  takes one page of a paged table.
- **Searching is the app's; bringing the rows in is Mofu's.** A device
  cannot search rows it does not hold. The app asks its own server, gets
  back keys, and hands them to Mofu, which fetches those rows (and their
  neighbours, if wanted) over its own socket. From then on they are held
  like any others: kept current, and read through the app's own library.
  Rows are not put into the device's tables from anywhere else, because
  only what comes in order on the socket is known to be no older than what
  the device has.
- **What it does not do.** Pages cannot be cut any other way than by
  arrival: not "next month's events", not "the rows that are mine". And
  Mofu runs no query on the server for the app.

**Rows chosen by a condition are not synced as such**, and that is meant. A
device that held "the rows where this is true" would need the server to
work out, for every reader, which rows came into view and which left it
with each change. Mofu's answer to "these people see these rows" is a sync
actor for them ([Access control](/docs/architecture/access)). A table that is not synced at all is simply not
named to Mofu.
