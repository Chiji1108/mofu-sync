---
title: On the device
---

Mofu is given the database the app already has open. It creates its own
tables, prefixed `mofu_`, in it.

## Setting it up

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

The app opens its database and runs its migrations as before, then names
its synced tables to Mofu with the library's own types. What is said of
each table is what the server says of it
([Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check)),
and the column that holds the row's sync actor.

```ts title="web/src/sync.ts"
export const client = new SQLocalDrizzle({ databasePath: 'workspace.sqlite3', reactive: true })
// ...
export const sync = await mofu({
  // The SQLite the app runs on, and the library its tables are declared in.
  database: sqlocal(client),
  tables: tables(schema, {
    tasks: { actor: 'workspace', counters: ['votes'], merged: { notes: yjs() } },
    messages: { actor: 'workspace', partitionBy: 'channelId', paged: true },
    reactions: { actor: 'workspace', goesWith: { table: 'messages', by: ['messageId'] } },
  }),
```

```swift title="ios/Sources/Workspace/App.swift"
prepareDependencies {
  $0.defaultDatabase = try! appDatabase()
  $0.defaultMofu = try! Mofu(
    for: $0.defaultDatabase,
    server: URL(string: "https://workspace.example/sync")!,
    schema: 1,
    token: sessionToken,
    tables: [
      .table(Task.self, actor: \.workspace, counters: [\.votes]),
      .table(Message.self, actor: \.workspace, partition: \.channelID, paged: true),
      .table(Reaction.self, actor: \.workspace, goesWith: Message.self, by: [\.messageID]),
    ]
  )
}
```

```kotlin title="android/Sync.kt"
val db = Room.databaseBuilder<AppDatabase>(context, "workspace.db")
    .setDriver(BundledSQLiteDriver())
    .build()
val mofu = Mofu.start(db) {
    server("https://workspace.example/sync")
    token(::sessionToken)
    schema(1)
    table(TaskEntity::class) {
        actor(TaskEntity::workspace)
        counter(TaskEntity::votes)
    }
    table(MessageEntity::class) {
        actor(MessageEntity::workspace)
        partition(MessageEntity::channelId)
        paged()
    }
    table(ReactionEntity::class) {
        actor(ReactionEntity::workspace)
        goesWith(MessageEntity::class, ReactionEntity::messageId)
    }
}
```

```rust title="desktop/src/main.rs"
async fn start(db: DatabaseConnection) -> Result<Mofu, mofu_seaorm::Error> {
    // The app has opened its database and run its migrations.
    Mofu::builder(db)
        .server("https://workspace.example/sync")
        .token(session_token)
        .schema(1)
        .table(
            Table::of(task::Entity)
                .actor(task::Column::Workspace)
                .counter(task::Column::Votes),
        )
        .table(
            Table::of(message::Entity)
                .actor(message::Column::Workspace)
                .partition(message::Column::ChannelId)
                .paged(),
        )
        .table(
            Table::of(reaction::Entity)
                .actor(reaction::Column::Workspace)
                .goes_with(message::Entity, [reaction::Column::MessageId]),
        )
        .start()
        .await
}
```

- **The columns are the library's own**: a SeaORM `Column`, a key path
  of a SQLiteData table, a property of a Room entity, a column of a
  Drizzle table. A column that is
  not the table's does not compile.
- **A client is three parts**: a core, a part for the SQLite the app
  runs on, and a part for the library its tables are declared in
  ([Packages](/docs/architecture/packages#the-three-parts-of-a-client)).
  In the browser they are three packages, since Drizzle's tables run on
  more than one SQLite. In Swift, Kotlin and Rust one package holds all
  three for now.
- **Nothing is called to write.** The app writes through its library, and
  the trigger records it.

```ts title="web/src/channel.ts"
// An ordinary write. A trigger records it in the same transaction, and
// Mofu sends it when it can. Nothing of Mofu's is called.
await db.insert(messages).values({
  id: crypto.randomUUID(),
  workspace: 'workspaces/design-team',
  channelId: 'development',
  author: 'alice',
  body,
})
```

```swift title="ios/Sources/Workspace/ChannelView.swift"
// An ordinary write. A trigger records it in the same transaction, and
// Mofu sends it when it can. Nothing of Mofu's is called.
try? database.write { db in
  try Message.insert {
    Message(
      id: UUID().uuidString,
      workspace: "workspaces/design-team",
      channelID: "development",
      author: "bob",
      body: body
    )
  }
  .execute(db)
}
```

```kotlin title="android/Sync.kt"
// An ordinary write. A trigger records it in the same transaction, and
// Mofu sends it when it can. Nothing of Mofu's is called.
db.messages().insert(
    MessageEntity(
        id = UUID.randomUUID().toString(),
        workspace = "workspaces/design-team",
        channelId = "development",
        author = "charlie",
        body = body,
    )
)
```

```rust title="desktop/src/main.rs"
// An ordinary write. A trigger records it in the same transaction, and
// Mofu sends it when it can. Nothing of Mofu's is called.
message::ActiveModel {
    id: Set("m-41c7".to_owned()), // made here, at random
    workspace: Set("workspaces/design-team".to_owned()),
    channel_id: Set("development".to_owned()),
    author: Set("dana".to_owned()),
    body: Set("Sounds good!".to_owned()),
}
.insert(db)
.await?;
```

## Capturing the app's changes

For each synced table Mofu creates triggers. When the app writes a row in the
ordinary way, the trigger records it in the same transaction. The app's write
and the record commit together or not at all, whichever library made the
write.

**The device keeps a log of what it has yet to send.**

- A trigger records one operation for each row written: that it was
  inserted, with its values; that these columns were updated, with their
  new values; or that it was deleted. For a counter it records how much
  was added ([Counters](/docs/architecture/conflicts#counters)).
- Every operation has a number of its own, which it keeps for good. The
  server remembers the last number it has applied from each device. That
  is how a change is applied once, even after the app is closed mid-send
  or its database is put back from a backup
  ([Seq](/docs/spec/device-state#seq)).
- Recording and sending are separate. Three edits to one title are three
  operations on the device, and may be one value sent
  ([How operations combine](/docs/spec/device-state#how-operations-combine)).
- An operation leaves the log when the server says its batch was applied.
  Until then each is kept as it was recorded, so a device offline for
  weeks holds one for each write.
- Beside the log Mofu keeps what the server has confirmed. For a row the
  app has not touched, that is the row in the app's table. For a row the
  log names, Mofu keeps the confirmed row apart, with the version of
  every column
  ([A rule for each column](/docs/architecture/conflicts#a-rule-for-each-column)).
- What the app reads is the confirmed rows with the log applied on top,
  by the rule the server applies changes by
  ([Confirmed and pending](/docs/architecture/confirmed-and-pending)).

The device writes more this way than it would by only noting which columns
changed, and holds an edited row twice. That is its own SQLite, on the
person's own machine. What is paid for is the server, and the device's
log adds nothing there. The server holds the latest state and a short log
of its own ([What Mofu does there](/docs/architecture/server#what-mofu-does-there),
[Cost](/docs/architecture/cost)).

When Mofu itself writes (applying what the server sent), a flag in its own
table tells the triggers to record nothing. The flag is set and cleared
inside Mofu's write transaction. SQLite lets one transaction write at a
time and shows no other connection what is uncommitted, so no write of the
app's can run under the flag.

## Sending

- A batch is the log up to some operation, and that operation's number is
  the batch's. The server remembers the last number it applied for each
  client.
- One batch is in flight per sync actor at a time. Nothing is sent back
  for it alone. What the batch did comes down with everyone else's
  changes, in the server's order, marked as the device's own and saying,
  for each change, whether it was applied, rejected or found gone.
- On reading that, the device drops the batch from its log and works its
  rows out again. A change the server corrected or refused shows as the
  confirmed row, with nothing to put back.
- If that message is lost, the device hears the same on reconnecting,
  from the change log or from the last message of catching up.
- The log survives the app being closed. A change is lost only if the
  database is.
- A database put back from a backup may hold operations the server has
  long applied. The number the server names shows which, and those are
  dropped, not sent again.

A change that did not hold is handed to the app, for telling the person.
There is nothing to put back: the row is already as the server has it.

```ts title="web/src/channel.ts"
return sync.told((told) => {
  switch (told.why.kind) {
    case 'rejected':
      return console.warn(`${String(told.table)} was not saved: ${told.why.reason}`)
    case 'gone':
      return console.warn(`${String(told.table)} was deleted before your change arrived`)
    case 'removed':
      return console.warn(`a change to ${String(told.table)} may not have been saved`)
  }
})
```

```swift title="ios/Sources/Workspace/ChannelView.swift"
for await told in mofu.told {
  switch told.why {
  case .rejected(let reason): print("\(told.table) was not saved: \(reason)")
  case .gone: print("\(told.table) was deleted before your change arrived")
  case .removed: print("a change to \(told.table) may not have been saved")
  }
}
```

```kotlin title="android/Sync.kt"
mofu.told.collect { told ->
    when (val why = told.why) {
        is Why.Rejected -> println("${told.table} was not saved: ${why.reason}")
        Why.Gone -> println("${told.table} was deleted before your change arrived")
        Why.Removed -> println("a change to ${told.table} may not have been saved")
    }
}
```

```rust title="desktop/src/main.rs"
let mut told = sync.told();
while let Ok(t) = told.recv().await {
    match t.why {
        Why::Rejected(reason) => eprintln!("{} was not saved: {reason}", t.table),
        Why::Gone => eprintln!("{} was deleted before your change arrived", t.table),
        Why::Removed => eprintln!("a change to {} may not have been saved", t.table),
    }
}
```

## Receiving

- The device keeps, per sync actor, how far it has received (a cursor). On
  connecting it sends the cursor and gets everything after it: the changes
  the sync actor has kept since, or the whole of it if the device was away
  for longer than they are kept.
- Received changes, the new cursor and the rows worked out again are
  written in one transaction.
- Nothing received is weighed against what the app has edited. It is
  written to the confirmed rows; a row the app has edited then shows the
  new confirmed row with the app's edits on top, a counter the confirmed
  value plus what this device has added.
- Columns of the device's table that are not synced are never touched, except
  that a row deleted elsewhere is deleted whole.
- If the server is not the one the device last spoke to, the device takes the
  whole sync actor again.
- For a paged table ([Partial sync](/docs/architecture/partial-sync)) the device also keeps which stretches of
  it are whole. A received change to a row it does not have is passed over.

## Turning sync on where there is already data

An app may gain sync after its users have data (an update that adds it), or a
person may sign in on a second device that already has some.

Rows that were there before Mofu's triggers are not in the log and would never be
sent. So when a table is first joined to a sync actor, the app chooses:

- **keep**: every row already there is put in the log as inserted and goes to the
  sync actor, where it merges with what the sync actor has ([Conflict resolution](/docs/architecture/conflicts));
- **replace**: the rows already there are removed and the sync actor's are
  taken.

Mofu never does either without being told.

## In a browser

The browser client sits inside [SQLocal](https://sqlocal.dev): SQLite
kept in the browser's own file system, with Drizzle on top. It is a
device like the others, with three things of its own.

- **One file is one device.** Tabs that open the same file are one
  device seen several times: each writes, each sees what arrives, and
  one of them, whichever holds a lock, sends and receives. A tab given
  another file is another device, which is how two tabs show sync in a
  demo.
- **The browser may clear the database**, and with it changes not yet
  sent. Mofu says whether the browser has promised to keep it, and the
  app asks it to.

```ts title="web/src/channel.ts"
// A browser may clear a site's storage, and what was not yet sent with
// it. The app asks the browser to keep it, and says so if it will not.
if (!(await sync.kept()) && !(await navigator.storage.persist())) {
  console.warn('Changes made offline may be lost if the browser clears this site')
}
```

- **A database that was cleared comes back empty** and takes its sync
  actors whole, as a new device does. What it had not sent is lost, and
  nothing can say so afterwards.

## Noticing

Triggers make sure nothing is missed. They do not tell anyone.

- **The screen.** Mofu writes through the app's own database, so the app's
  library notices as it would any write. With SQLiteData that database is the
  GRDB writer `@FetchAll` already watches. With Room (3.0 and later, which is all Mofu supports) it must be checked
  that writes made this way reach a `Flow`; if they do not, Mofu tells Room
  which tables changed (`InvalidationTracker.refreshAsync`).
- **Mofu itself.** A commit on the app's connection wakes the sender. How
  that hooks into a connection the app owns differs by library and is part of
  each client's work: GRDB and sqlx can tell of every commit; Room cannot,
  and there Mofu watches its log through Room's `InvalidationTracker`.
- **Other processes** (a widget, an app extension) write through their own
  connection, which Mofu does not hear. Their operations are in the log all the
  same; Mofu sends them when it next looks (on coming to the front, on a
  platform notification). Late, never lost.

## Old and new versions of the app

- The app declares a schema number for its synced tables.
- A device does not write columns it does not know, so an old app cannot wipe
  a new column.
- A device that receives a column it does not know drops it. When the app is
  updated and its schema number rises, Mofu takes every sync actor again from
  the start, so the dropped values arrive.
- The server names the oldest schema number it still takes; older apps are
  told to update.

## When the app changes its tables

The app changes its tables with its own migrations, as before. Mofu follows.

- **Each start, Mofu makes its triggers match the tables.** When the app
  names its tables, Mofu reads each one's shape from SQLite and makes its
  triggers again where they differ. So the app migrates first, then names
  its tables, and writes to them only after. Adding a column or a table
  needs nothing else.
- **A migration that removes or rebuilds runs inside a call of Mofu's.**
  The triggers name the columns they watch, and SQLite does not mend a
  trigger when its column goes: on 3.50 the column is dropped and every
  later write to the table fails. So for a migration that drops a column,
  or rebuilds or drops a synced table, Mofu takes its triggers off first
  and puts them back after.
- **What a migration writes inside that call is not sent.** Every device
  runs the same migration; each sending its result would be the same edit
  many times over, some of them over newer values. Values that must change
  for everyone are changed once, on the server ([Changing the tables later](/docs/architecture/tables#changing-the-tables-later)).
- **What the log holds for what is gone is dropped**: a removed column's
  values, a removed table's operations.
- **A table the app stops naming** loses its triggers and its operations in the log. The table
  and its rows are the app's, and stay.
