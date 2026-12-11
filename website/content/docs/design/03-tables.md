---
title: "3. Tables"
---

## 3.1 Where the shape is written

The server's table definitions are the source of truth. The first-class way to
write them is Drizzle, because the server is TypeScript and Drizzle
gives the types the app's checks are written against. Underneath, what Mofu
relies on is the SQLite table itself.

Each device declares the same tables in its own way: a Room `@Entity`, a
SQLiteData `@Table`, a SeaORM entity. Nothing is generated across
languages.

Both sides are SQLite, so a table means the same thing on both. What travels
is a table's name, a row's key, a column's name and a SQLite value (integer,
real, text, blob or null). There is no separate wire schema for the app's
data.

One value needs care: a SQLite integer is 64 bits, and JavaScript's ordinary
number does not hold every one of them. Whether the server carries them
whole has to be tried on a Durable Object before it is promised (section [11](/docs/design/11-open)).

## 3.2 Telling Mofu, and the check

Two things are kept apart: how the app names its synced tables to Mofu, and
how the two sides are known to agree.

- **Naming them** uses the library's own declarations: the app hands Mofu its
  `@Table` types, its `@Entity` classes, its SeaORM entities. That is the
  typed, natural thing in each library, and it is all the app writes.
- **Agreeing** is judged from the database, not from the declarations. A
  declaration says what the app's code expects; it does not say what
  not-null, default or key the table really has. So each platform's tests
  open the database the app would create and write out the shape of its
  synced tables as SQLite reports it, and `@mofu-sync/check` compares that
  with the server's and fails CI when they differ.

The check knows the differences that are allowed:

- a device table may have columns the server does not (device-only columns);
- a device table has a column naming the sync actor a row belongs to, where
  the server has none (section [3.4](/docs/design/03-tables#34-one-device-many-sync-actors));
- tables not named to Mofu are ignored on both sides.

Two things beside the shape are compared, because a device must know them:
which columns each side holds as counters (section [5.2](/docs/design/05-when-two-changes-meet#52-counters)), and which tables
each side holds as paged (section [3.6](/docs/design/03-tables#36-tables-too-large-to-hold-whole)).

## 3.3 What a synced table must hold to

Mofu takes rows the app wrote, so synced tables carry a few rules. Tables that
are not synced carry none. The check enforces the ones it can see.

- **The key is one column and is made on the device.** A random id, not a
  counter: two devices would give the same number to different rows. A fixed
  name (a setting's name) is fine too; two devices that make the same row
  then merge into one.
- **A key is never used again** for a different row. A deleted row does not
  come back for as long as the delete is remembered (section [5](/docs/design/05-when-two-changes-meet)).
- **A column added later is nullable or has a default**, the same on both
  sides. An older app inserts rows without it (section [3.5](/docs/design/03-tables#35-changing-the-tables-later)).
- **Promises between rows can break for a moment.** Columns merge one by one
  and rows arrive one by one, so a row can arrive before the row it points
  to. Synced tables do not enforce foreign keys against each other, and a
  uniqueness rule other than the key will reject one of two honest devices.
- **A counter is an integer column, not null, with a default of 0**
  (section [5.2](/docs/design/05-when-two-changes-meet#52-counters)).
- **A row does not move between sync actors.** Moving is a delete in one sync
  actor and an insert, under a new key, in the other.

## 3.4 One device, many sync actors

A group's sync actor holds one group's rows. A device holds the rows of every
group it is in, in one table. So on the device each synced table says which
sync actor a row belongs to: either a column holds it, or the whole table
belongs to one fixed sync actor (the person's own). The app says which when it
names the table to Mofu.

Everything Mofu keeps on the device is kept per sync actor.

## 3.5 Changing the tables later

An app's tables change as the app grows, and at any moment some devices run
an older version of the app than others. So a change is made in an order
that every version in use can live with.

- **The server changes first.** A new server is deployed, then the apps that
  need it. A sync actor never meets a table or column it does not know.
- **Adding is free.** A new table, or a new column that is nullable or has a
  default, can be added at any time. Older apps neither send it nor keep it
  (section [6.6](/docs/design/06-on-the-device#66-old-and-new-versions-of-the-app)).
- **Removing takes two steps.** First an app is released that no longer
  uses the column or table, while the server keeps it; a column that older
  apps must still be able to leave out is nullable or has a default. When
  the server no longer takes the older apps' schema number, it removes the
  column or table.
- **Nothing is renamed or retyped in place.** A new column is added, the
  values are copied on the server by a write through Mofu (section [7.3](/docs/design/07-on-the-server#73-what-mofu-does-there)),
  and the old column is removed as above. Some device always holds the old
  name; there is no moment at which all of them can switch. In the same
  way a column does not become a counter, or stop being one.
- **The key does not change.** A table that needs another key is a new
  table.

How a device and a sync actor carry this out is in sections [6.7](/docs/design/06-on-the-device#67-when-the-app-changes-its-tables) and [7.4](/docs/design/07-on-the-server#74-when-the-tables-change).

## 3.6 Tables too large to hold whole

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
actor for them (section [4](/docs/design/04-who-may-do-what)). A table that is not synced at all is simply not
named to Mofu.
