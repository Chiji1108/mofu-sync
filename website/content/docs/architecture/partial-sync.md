---
title: Partial sync
---

By default a device holds every row of a synced table. For a table that
only grows (the lines of a chat, a feed, a log people read) the app marks
it **paged**, on the server and where it names the table on the device:

- **A device holds the newest rows, and older ones as it asks.** It asks
  for the newest page first, and from then on receives every new row.
  Older rows come a page at a time when the app asks: before these, after
  these, around this row. After time away it is sent what came meanwhile.
  Where that is more than the server keeps or will send, it starts over,
  and takes the newest page again.
- **Pages are cut in the order rows reached the server.** The server
  already numbers every row by when it was made there, so the app adds no
  column. A new row is always the newest, so a page once held stays whole:
  nothing later lands inside it. The app sorts and shows the rows by any
  column it likes; only where the pages are cut is fixed.
- **The app can read where a row stands.** The number a row arrived at is
  kept on the device beside the row, and the app can read it: to say which
  of two rows came first, or to keep "read up to here" as a number that
  only grows. A row the device made has none until the server has confirmed it.
  So the app needs no counter of its own handed out by the server, and the
  key stays one made on the device.
- **Everything else is the same**: writing, the rule for each column,
  counters, deletes. A device writes to the rows it holds.
- **Starting over is cheap.** A device that must take the sync actor again
  is sent nothing of a paged table, and asks for one page of it.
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

## In the app

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

A device says which sync actors it holds, and of a divided table which
partitions. Here Charlie, Alice, Bob and Dana each open a channel of a
workspace and scroll up.

```rust title="desktop/src/main.rs"
// Hold a workspace: its tasks arrive whole, its messages by the channel.
let workspace = sync.open("workspaces/design-team").await?;
let channel = workspace.partition(message::Entity, "development");

// The newest page now, and every new message from here on.
channel.want().await?;

// The person scrolls up.
let held = channel.older().await?;
if held.from_the_first {
    // Nothing older to ask for: the app shows the start of the channel.
}

// Reading is the app's own, through SeaORM, as before.
let _messages = message::Entity::find().all(db).await?;

// A search of the app's own server gave a key: bring that message in.
workspace.fetch(message::Entity, ["m-8d2f".to_owned()]).await?;

// The person leaves the channel.
channel.let_go().await?;
```

```swift title="ios/Sources/Workspace/ChannelView.swift"
// Hold a workspace: its tasks arrive whole, its messages by the channel.
let workspace = try await mofu.open("workspaces/design-team")
let channel = workspace.partition(Message.self, "development")
// The newest page now, and every new message from here on.
atTheStart = try await channel.want().fromTheFirst
self.channel = channel
// ...
// The person scrolls up.
guard let held = try? await channel?.older() else { return }
atTheStart = held.fromTheFirst
```

```kotlin title="android/Sync.kt"
// Hold a workspace: its tasks arrive whole, its messages by the channel.
val workspace = mofu.open("workspaces/design-team")
val channel = workspace.partition(MessageEntity::class, "development")

// The newest page now, and every new message from here on.
channel.want()

// The person scrolls up.
val held = channel.older()
if (held.fromTheFirst) {
    // Nothing older to ask for: the app shows the start of the channel.
}

// The person leaves the channel.
channel.letGo()
```

```ts title="web/src/channel.ts"
// Hold a workspace: its tasks arrive whole, its messages by the channel.
const workspace = await sync.open('workspaces/design-team')
const channel = workspace.partition('messages', 'development')

// The newest page now, and every new message from here on.
await channel.want()

// The person scrolls up.
const held = await channel.older()
if (held.fromTheFirst) {
  // Nothing older to ask for: the app shows the start of the channel.
}

// Reading is the app's own, through SQLocal: the query runs again when
// a message arrives, or is written in this tab or another.
client
  .reactiveQuery(db.select().from(messages).where(eq(messages.channelId, 'development')))
  .subscribe(show)

// A search of the app's own server gave a key: bring that message in.
await workspace.fetch('messages', [{ id: 'm-8d2f' }])

// The person leaves the channel.
await channel.letGo()
```

- **`want` and `older` say how much is held.** When every row from the
  first is held there is nothing older to ask for, and the app can show
  the start of the channel instead of a spinner.
- **Reading does not change.** The rows are in the app's own table; the
  app reads them through its library, which notices new ones as it does
  any write.

## What a device holds of a table

Data is divided in four steps. The first three say where a row belongs; the
last says how much of it a device holds.

| Step | What it is |
| --- | --- |
| Sync actor | who owns the rows, who may read them, and what is kept in one order |
| Table | the app's model |
| Partition | rows that belong together for as long as they exist |
| Range | how much of a partition a device holds, in the order the rows arrived |

Below these, a row is what is synced and a column is what a conflict is
judged by ([Conflict resolution](/docs/architecture/conflicts)).

A table that names no partition is one partition: the whole of it. So the
two kinds of table are two cases of one thing. A full table is one
partition held whole. A paged table is one partition held in part.

**A table can be divided into partitions** by a column that is never
changed (an event's calendar, a line's channel), and a device then holds
the partitions it asks for, each whole or in pages. That is built after
paged tables ([Roadmap](/docs/project/roadmap)). The reasons are in
[Where a row belongs](/docs/architecture/placement), with the rows that go
with a row and the rows kept from someone.

- **A partition is not a condition.** The column never changes, so a row
  never passes from one partition to another, and the server has nothing
  to work out when a row changes. That is what a condition cannot promise,
  and why pages are cut by arrival and by nothing else.
- **When it earns its place.** Many small divisions held by one device,
  where a sync actor for each would be a socket for each; or divisions
  that one check or one order must see together.
