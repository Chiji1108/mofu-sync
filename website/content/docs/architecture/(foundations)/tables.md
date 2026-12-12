---
title: Tables
---

## Where the shape is written

> **Proposed API.** This code shows how it is meant to read. It compiles
> against types in `packages/api`, nothing behind it is built, and it may
> change before the first release ([Packages](/docs/ecosystem/packages#the-proposed-api)).

The server's table definitions are the source of truth. The first-class way to
write them is Drizzle, because the server is TypeScript and Drizzle
gives the types the app's checks are written against. Underneath, what Mofu
relies on is the SQLite table itself.

Two tables of [the example app](/docs/build)'s workspace:

```ts title="server/schema.ts"
export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(), // made on the device
  title: text().notNull(),
  assignee: text(),
  notes: blob().$type<Uint8Array>(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
  votes: integer().notNull().default(0),
})
// ...
export const reactions = sqliteTable(
  'reactions',
  {
    messageId: text().notNull(),
    userId: text().notNull(),
    emoji: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
)
```

Nothing of Mofu's is in the table definitions: they are the app's, and
would read the same without sync.

Each device declares the same tables in its own way: a Room `@Entity`, a
SQLiteData `@Table`, a SeaORM entity. Nothing is generated across
languages. The task again, in Alice's browser, where the library is the
server's own:

```ts title="web/src/schema.ts"
export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(), // made here, at random
  workspace: text().notNull(),
  title: text().notNull(),
  assignee: text(),
  notes: blob().$type<Uint8Array>(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
```

And on Bob's iPhone, Charlie's Android phone and Dana's desktop. These
three leave out `notes`, a Yjs document
([Columns that merge](/docs/architecture/conflicts#columns-that-merge)):
a device neither writes nor keeps a column it does not have, and whether
Yjs can be had in each of their languages has not been looked into.

```swift title="ios/Sources/Workspace/Tables.swift"
@Table("tasks")
struct Task: Identifiable {
  let id: String
  var workspace: String
  var title = ""
  var assignee: String?
  var done = false
  var votes = 0
}
```

```kotlin title="android/Entities.kt"
@Entity(tableName = "tasks")
data class TaskEntity(
    @PrimaryKey val id: String,
    val workspace: String,
    val title: String,
    val assignee: String?,
    @ColumnInfo(defaultValue = "0") val done: Boolean = false,
    @ColumnInfo(defaultValue = "0") val votes: Long = 0,
)
```

```rust title="desktop/src/entities.rs"
#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
#[sea_orm(table_name = "tasks")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub workspace: String,
    pub title: String,
    pub assignee: Option<String>,
    #[sea_orm(default_value = false)]
    pub done: bool,
    #[sea_orm(default_value = 0)]
    pub votes: i64,
}

impl ActiveModelBehavior for ActiveModel {}
```

Each has a column the server's table does not, `workspace`
([One device, many sync actors](#one-device-many-sync-actors)).

Both sides are SQLite, so a table means the same thing on both. What travels
is a table's name, a row's key, a column's name and a SQLite value (integer,
real, text, blob or null). There is no separate wire schema for the app's
data.

One value needs care: a SQLite integer is 64 bits, and JavaScript's ordinary
number does not hold every one of them. Whether the server carries them
whole has to be tried on a Durable Object before it is promised ([Open questions](/docs/project/open-questions)).

## Telling Mofu, and the check

Two things are kept apart: how the app names its synced tables to Mofu, and
how the two sides are known to agree.

- **Naming them** uses the library's own declarations: the app hands Mofu its
  `@Table` types, its `@Entity` classes, its SeaORM entities. That is the
  typed, natural thing in each library, and it is all the app writes.
  On the server, what Mofu needs beside the tables is said where the
  sync actor is set up, by the table's name: which are synced, and for
  each what is not in the table itself.

  ```ts title="server/workspace.ts"
  tasks: {
    columns: {
      assignee: { conflict: 'reject' },
      done: { conflict: (held, arriving) => held || arriving }, // once done, done
      notes: yjs(), // edits by two people merge
      votes: counter(),
    },
  },
  messages: {
    partitionBy: 'channelId',
    sync: paged({ pageSize: 50 }),
  // ...
  reactions: {
    goesWith: { table: 'messages', by: ['messageId'] },
    // ...
  },
  ```

  The compiler refuses a counter on a column that is text or may be
  null, a partition that is not a column of the table, and a rule
  written for another type than the column's. It cannot see that a
  counter's default is 0, or that the columns a row names its parent by
  are the parent's key: Drizzle's types do not carry a key of several
  columns. Those are left to `@mofu-sync/check` and to the sync actor
  when it starts.
- **Agreeing** is judged from the database, not from the declarations. A
  declaration says what the app's code expects; it does not say what
  not-null, default or key the table really has. So each platform's tests
  open the database the app would create and write out the shape of its
  synced tables as SQLite reports it, and `@mofu-sync/check` compares that
  with the server's and fails CI when they differ.

The check knows the differences that are allowed:

- a device table may have columns the server does not (device-only columns);
- a device table has a column naming the sync actor a row belongs to, where
  the server has none ([One device, many sync actors](/docs/architecture/tables#one-device-many-sync-actors));
- tables not named to Mofu are ignored on both sides.

Some things beside the shape are compared, because a device must know them:
which columns each side holds as counters ([Counters](/docs/architecture/conflicts#counters)) or merges, and by what, which tables
each side holds as paged ([Partial sync](/docs/architecture/partial-sync)), and for each table its
partition column and the row its rows go with
([Where a row belongs](/docs/architecture/placement)).

## What a synced table must hold to

Mofu takes rows the app wrote, so synced tables carry a few rules. Tables that
are not synced carry none. The check enforces the ones it can see.

- **The key is made on the device.** A random id, not a counter: two
  devices would give the same number to different rows. A fixed name (a
  setting's name) is fine too; two devices that make the same row then
  merge into one.
- **The key may be several columns**, declared as the app's library
  declares it. One row for each person and chat is keyed by the two, and
  the columns stay ordinary ones to join on. No column of a key is null.
- **A thing with fields that change apart is one row**, with a column for
  each (a day's pattern, its start, its end), not a row for each field.
  Mofu already keeps a version for every column
  ([A rule for each column](/docs/architecture/conflicts#a-rule-for-each-column)).
- **A key can be used again.** A row deleted and made again under its key
  (a reaction taken off and put back) is a new row to Mofu, which tells
  the two apart by a mark of its own
  ([Conflict resolution](/docs/architecture/conflicts)). The app keeps no
  column for it.
- **A column added later is nullable or has a default**, the same on both
  sides. An older app inserts rows without it ([Changing the tables later](/docs/architecture/tables#changing-the-tables-later)).
- **Promises between rows can break for a moment.** Columns merge one by one
  and rows arrive one by one, so a row can arrive before the row it points
  to. Synced tables do not enforce foreign keys against each other, and a
  uniqueness rule other than the key will reject one of two honest devices.
- **A counter is an integer column, not null, with a default of 0**
  ([Counters](/docs/architecture/conflicts#counters)).
- **A column that merges holds a document whole**, as bytes, and null
  where there is none yet
  ([Columns that merge](/docs/architecture/conflicts#columns-that-merge)).
- **A row does not move between sync actors.** Moving is a delete in one sync
  actor and an insert, under a new key, in the other. The same holds
  inside a sync actor for whatever places a row
  ([Where a row belongs](/docs/architecture/placement)).

## One device, many sync actors

A group's sync actor holds one group's rows. A device holds the rows of every
group it is in, in one table. So on the device each synced table says which
sync actor a row belongs to: either a column holds it, or the whole table
belongs to one fixed sync actor (the person's own). The app says which when it
names the table to Mofu.

In the example every table has a `workspace` column, and the app names
it with the table ([On the device](/docs/architecture/device#setting-it-up)).
Its value is the sync actor's name, as the app's Worker knows it.

Everything Mofu keeps on the device is kept per sync actor.

## Changing the tables later

An app's tables change as the app grows, and at any moment some devices run
an older version of the app than others. So a change is made in an order
that every version in use can live with.

- **The server changes first.** A new server is deployed, then the apps that
  need it. A sync actor never meets a table or column it does not know.
- **Adding is free.** A new table, or a new column that is nullable or has a
  default, can be added at any time. Older apps neither send it nor keep it
  ([Old and new versions of the app](/docs/architecture/device#old-and-new-versions-of-the-app)).
- **Removing takes two steps.** First an app is released that no longer
  uses the column or table, while the server keeps it; a column that older
  apps must still be able to leave out is nullable or has a default. When
  the server no longer takes the older apps' schema number, it removes the
  column or table.
- **Nothing is renamed or retyped in place.** A new column is added, the
  values are copied on the server by a write through Mofu ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)),
  and the old column is removed as above. Some device always holds the old
  name; there is no moment at which all of them can switch. In the same
  way a column does not become a counter, or stop being one.
- **The key does not change.** A table that needs another key is a new
  table.

The steps for each kind of change are in
[Change a synced table](/docs/guides/change-tables). How a device and a sync actor carry this out is in [When the app changes its tables](/docs/architecture/device#when-the-app-changes-its-tables) and [When the tables change](/docs/architecture/server#when-the-tables-change).
