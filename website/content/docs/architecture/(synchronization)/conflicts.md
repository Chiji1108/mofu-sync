---
title: Conflict resolution
---

The server decides, column by column, in the order it took the changes.

- **Per column, the change the server took later stays**, unless the app
  has said otherwise for that column ([Column strategies](/docs/architecture/conflicts#column-strategies)). The device's clock is
  not used unless the app asks for it. A change made offline at 10:00 and delivered at 12:00 wins over
  one made and delivered at 11:00. That is the rule, not an accident of it.
- **Columns are independent.** Two devices changing different columns of one
  row both keep their change.
- **A delete stays.** The app deletes a row with an ordinary `DELETE`. Mofu
  remembers that the key was deleted, in its own table. Changes made
  without knowing of the delete are dropped, and the device that sent
  them is told the row is gone.
- **A row made again is another row.** The key says which row the app
  means; a **generation**, a few random bytes Mofu makes with each insert
  and keeps for the app, says which life of it. An insert made by a
  device that knew of the delete starts a new life under the same key.
  An update or a delete names the life it was made on, so an edit to the
  old one never lands on the new one. The device makes the generation,
  not the server: a row made offline can be edited, deleted and made
  again before the server has heard of it.
- **An update never makes a row.** Inserting and updating are different
  changes. An update to a row the server does not have is answered "gone",
  so nothing half-made appears whatever tombstones have expired.

**Deletes are remembered for 90 days.** A tombstone expires when it is older
than that.

- The promise to the app: nothing younger than 90 days brings a deleted
  row back. An insert older than that, never sent until now or restored
  from an old copy of the database, makes the row again, because the server
  can no longer tell it from a new row.

**A device that was away for longer than that takes the whole sync actor again**, since it might hold a row it would
not be told is gone. Its own unsent changes are kept.

The rules are in [the protocol](/docs/spec), [Tombstone expiry](/docs/spec/actor-state#tombstone-expiry).

## Column strategies

Each synced column has a **strategy**: how it is synced. With nothing
said, a column is a value that the last write to arrive replaces. The others are said where the table is, under `columnStrategies`:

```ts title="server/schema.ts"
export const tasks = synced(sqliteTable('tasks', columns.task), {
  columnStrategies: {
    assignee: resolve.rejectConflict(),
    done: resolve.any(), // once done, done
    notes: yjs(), // edits by two people merge
    votes: counter(),
  },
})
```

Mofu has a server that every change passes through, in one order. So a
strategy does not have to be a CRDT, and most are far less. Each needs
only what the server cannot give it. They come in three kinds, by what a
device sends:

| Kind | A device sends | Strategies | What every client needs |
| --- | --- | --- | --- |
| **Value** | the value written, the version it was written on, and when | none said, or `resolve`: `.rejectConflict()`, `.latestEdit()`, `.first()`, `.max()`, `.min()`, `.any()`, `.all()`, or a function of the app's | nothing of the strategy: a value is a value |
| **Operation** | what the write did | `counter()`, `set()`, `map()` | Mofu's own code for it, which every client has |
| **Payload** | a part of a document, in a library's format | `yjs()`, a format of the app's own (`custom()`) | the library, in its language |

A strategy has three parts, and they have different owners:

- **Representation**: what a device records of a write and sends. Device
  and server must agree on it, so it is in the sync contract
  ([The sync definition](/docs/architecture/definition)).
- **Compaction**: how a device joins writes before sending them. It
  follows from the representation and never loses anything: amounts add
  up, a document's edits are one payload, and **values are not joined at
  all**. Every write of a value is sent, in order.
- **Resolution**: what the server makes of a value that arrives. It is
  the server's alone. No device is told it, and it can change without a
  client being released.

That last split is what a server in the middle buys. A device does not
have to know that a column keeps the greater of two values. It sends
70, then 30; the server keeps 70; the confirmed row says so.

### Values, and how they are resolved

Mofu can tell when two changes really met. Both sides keep a version for
every column of every row: the server's count at the change that last set
it. With each value a device sends, it says which version its edit was made
on. If the server's version of the column is newer, someone else changed it
in between, and the two edits were made without sight of each other. That is
a **conflict**.

| Strategy | The server writes | For |
| --- | --- | --- |
| none said | the arriving value | most columns |
| `resolve.rejectConflict()` | the arriving value, unless there is a conflict: then the value held stays, and the device is told | who a task is assigned to; a slot being booked |
| `resolve.latestEdit()` | the arriving value, unless there is a conflict and the value held was edited later: then that stays, and the device is told | what several people, or one person's devices, set while offline, where the last to touch it should stand |
| `resolve.first()` | the arriving value, only where the column holds null | who took a request; when an invitation was accepted; who a message is from |
| `resolve.max()`, `resolve.min()` | the greater, or the lesser, of the value held and the value arriving | how far someone has read; the earliest time seen |
| `resolve.any()`, `resolve.all()` | true if either is; true only if both are | done, once done; allowed, while no one objects |
| `resolve(function)` | what the app's function returns, unless it refuses | anything else the app can say as a function of two values |

They are one thing: **a function of the value held, the value arriving and whether they are in conflict, which returns the value to hold
or refuses the write.** `resolve` takes one of the app's own, and those named on it are ready made. `latestEdit` is the
exception: it needs the time of each edit, which the server keeps for the columns that ask for it.

- **A resolution runs on every write, in conflict or not.** 30 written
  over a 50 the device had seen is no conflict, and under `max()` the
  column still holds 50.
- **Applied does not mean changed.** That write is answered *applied*:
  the server resolved it. Nothing was written, so no version is taken,
  no one is told of a change, and no other device hears of it. The
  device that sent it is still answered, and shows 50 again.
- **A device shows what its app wrote until the server answers.** It
  does not know the resolution, and does not guess. For a moment it
  shows 30.
- **The server's own writes are not resolved.** Code in the sync actor
  that sets a `max()` column to 0 sets it to 0. That is an update like
  any other, and does not undo writes still on their way: a device that
  wrote 40 while offline will raise it again. To begin again, restart the
  column ([Restarting a column](#restarting-a-column)).
- **A function of the app's own is written where the column is named**, with the other strategies. It is
  the server's alone all the same: what is generated for devices has none of it.

  ```ts
  columnStrategies: { priority: resolve(({ current, incoming, conflict }) => (conflict ? Math.max(current, incoming) : incoming)) }
  ```

  It is given values only, and must give the same answer for the same
  ones. Who is writing, and what else the database holds, is the check's
  to ask ([Access control](/docs/architecture/access)): the check is of
  a row, and this is of a column.
- **The device keeps the versions; that is Mofu's work, not the app's.**
  They sit in Mofu's own table beside the app's and are written with every
  value received. They are the server's numbers, so no device clock is
  involved in saying whether there is a conflict, and they make the test exact whenever the edit was made, even
  halfway through catching up.
- **Mofu does not implement a text CRDT.** A column can hold one that a
  library implements ([Columns that merge](#columns-that-merge)).
- **A rule about what the row holds is a check**, not one of these: "no more
  than ten members", "a booked slot cannot be booked". The check ([Access control](/docs/architecture/access)) reads the tables and rejects. These are only about one column's values.

### The value given first

Under `first()` a column is filled once. What the devices write after that changes nothing.

```ts
// In `requests`: null until someone takes it.
columnStrategies: { takenBy: resolve.first() }
// In `messages`: never null, so it is whoever made the row.
columnStrategies: { author: resolve.first() }
```

- **First is first to reach the server**, as *last* is where nothing is said. For the
  earliest by a clock, `min()` of a time.
- **Null is no value.** It is what the column holds until it is filled, and a device that writes null
  to a filled column empties nothing. Any other value is one, 0 and the empty text too.
- **So a column that is never null is as its row was made.** No device changes it, and there is no strategy
  of another name for that.
- **It is not `rejectConflict`.** That refuses a write made without sight of the one held, and takes one
  made knowing of it. `first()` takes neither.
- **The device that came second is answered *applied***, as under `max()`, and shows the value
  that stands. Where the app must be told that the write was refused, the rule is a check for the row, or
  `resolve` for the column:

  ```ts
  columnStrategies: { takenBy: resolve(({ current, incoming }) => (current === null ? incoming : reject('someone has taken it'))) }
  ```
- **The server may still change it**, as it may any column: a request is given back by a write of the
  server's, or the column restarted.

### The edit made last

By default the change that arrives last stands. `latestEdit` asks for the one
*made* last, for a column where people work offline for long.

- **The clock is looked at only in a conflict.** An edit made knowing of the
  one held stands, whatever its device's clock says. Between two made
  without sight of each other, nothing but a clock can say which was later.
- **It does not promise the true order.** A device whose clock is behind
  loses conflicts it should have won, and one whose clock is ahead wins some
  it should have lost. Where that must not be, `rejectConflict` asks the person.
- **No edit is of the future.** The server takes none to be later than the
  moment it arrives. So an edit from a clock that is far ahead counts, at
  worst, as it would by default: as made when it arrived.
- **The same value written again counts.** Bob sets the shift to *day* at 12,
  not knowing that Alice did at 10. The value is as it was and the
  edit is later, so Dave's *night* of 11 does not stand.
  A device that already shows *day* and writes *day* has changed nothing,
  and nothing is sent.
- **The time goes to the server and no further.** Every write of a value is
  sent with its time, whatever the column's strategy, so a column can be
  given this one with no client released. The server keeps it only for
  columns that ask for it, and sends it to no device.
- **It is not a hybrid logical clock.** Those let devices with no server
  order what they have seen of each other. The versions above
  already say that, exactly.

### Sets and maps

A set is a column that holds a JSON array, and a map one that holds a
JSON object. The app writes the column whole, as it writes anything.

- **What is sent is what the write did**: the elements it put in and
  took out, the keys it set and removed. Two people who each add a tag
  have added two; neither write is the other's undoing.
- **The server applies them in the order they arrive.** One person takes
  a tag out, another puts it in: whichever reaches the server last
  stands. No element carries a mark of its own, and nothing grows with
  the edits made.
- **Rows are often the better set.** Where an element means something on
  its own, or is asked for by a query, it is a row
  ([Counters](#counters) says the same of counts).

## Restarting a column

An update changes a column within its generation. Restarting a column
begins a new generation of it.

```ts title="server/workspace.ts"
// Votes begin again at 0: a vote cast before this, on a device still offline, is not counted.
restartVoting(taskId: string) {
  this.mofu.reset(tasks, { id: taskId }, { votes: 0 })
}
```

A high score set back for a new season, votes begun again, a document
replaced by a template: in each, what was written before must not come
back. An update cannot say that. Written to 0, a counter still takes the
+1 a phone made on the train, and a `max()` column still takes the 40.

- **Only code in the sync actor restarts a column.** A device updates.
- **It is the same for every strategy.** Before any strategy is asked,
  the server looks at which generation of the column a write was made
  on. A write made on one that has ended is left out, whether it is a
  value, an amount, an element or a merge payload. No strategy has a
  rule of its own for it.
- **Such a write is answered `reset`**, not `rejected`: nothing was wrong
  with it. The app is told that it was `notSent`, and decides whether to make it again. Other columns
  of the same write are applied as ever.
- **A device stops showing the write when it hears the column was
  restarted**, and
  takes nothing out of its outbox: the server answers each write, sent
  or not, and only then does it leave.
- **A restarted document is a new document.** The app's `Y.Doc` is begun
  again from what the server put there. What a device typed into the old
  one is not merged into the new.
- **A column restarted with the value it held is still restarted.** Every
  device is told, since writes made before must stop counting.
- **A column never restarted costs nothing.** No generation is kept for
  it or sent with it.

It is the third of three, one inside the next:

| | Named by | Ended by | A write made before is |
| --- | --- | --- | --- |
| The sync actor's history | actor id | the actor is another, a contract the device no longer meets | handed back to the app at a reset |
| A row's life | row generation | delete | `gone` |
| A column's value | column generation | restart | `reset` |

What was made on one generation does not reach another.

## Counters

A counter is a column that is added to. Two devices that each add one have
added two.

- **The app writes an ordinary update** (`SET likes = likes + 1`). The
  trigger sees the value before and after and records the difference. The
  device sends the sum of the differences and the server adds it. Counters
  do not conflict.
- **Both sides must know the column is a counter**, because what is sent
  changes. It is said once, on the server, and is in the definition every device is given
  ([Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check)).
- **Every change a device makes to a counter is an addition.** Setting it
  to 0 sends "minus what it was"; if someone added one meanwhile, one is
  left. Only the server, writing through Mofu ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)), can set a
  counter to a value, and only restarting it keeps out what was added before
  ([Restarting a column](#restarting-a-column)).
- **What the screen shows** is the server's value plus what this device has
  added and not yet had confirmed. Mofu keeps the column at that.

**Rows are often the better counter.** Where each thing counted means
something on its own, a row for each is simpler and says more: one row per
person and post for a like, one row per device and day for usage. Each row
has one writer, nothing conflicts, and the count is a `SUM`. A counter
column is for a number with no such rows behind it.

## Columns that merge

A counter is the simplest case of something wider: a column whose changes
merge instead of conflicting. A document that two people type into is the
other case that matters. Mofu does not know how to merge a document, and
does not need to. It needs two functions, from a library that does:

| | A counter | A Yjs document |
| --- | --- | --- |
| The column holds | a number | the document's state, as bytes |
| **merge**: what is held, with what arrives | add | Yjs's merge |
| **diff**: what a device sends | how much it added | what it has that the confirmed state has not |

- **Merging must not care about order, nor about the same thing arriving
  twice.** Then nothing conflicts, and nothing is resolved: the server
  merges what arrives into what it holds, and gives the column a version
  as for any change.
- **The app writes the whole document to the column**, an ordinary write.
  The trigger records that the column changed, not by how much: a
  trigger cannot work out a document's difference. When Mofu sends, it
  works out what the document has that the confirmed state has not, and
  sends that. Without a `diff` the whole is sent, which is right and
  larger.
- **A device merges too.** What the screen shows is the confirmed
  document with the device's own unanswered edits merged in, by the same
  function ([Confirmed and pending](/docs/architecture/confirmed-and-pending)).
  So every client of an app must have the library in its language. A
  client that does not leaves the column out of its table: it neither
  writes it nor keeps it. It never treats the column as a value: that
  would write one document over another.
- **Mofu is still not a CRDT.** The sync actor orders every change as
  before. One column's contents are merged by a library; nothing else
  changes.
- **The format is the app's choice.** `@mofu-sync/yjs` is the one that is built, since
  the browser is built first and Yjs is at home there. Anything that
  gives the two functions will do, Automerge among them
  ([Integrations](/docs/reference/integrations)).

In [the example app](/docs/build) a task's notes are a Yjs
document. In the schema it is one word beside the counter. Alice's browser gives Mofu the same library (`formats: [yjs()]`), and the
app binds an editor to the column:

```ts title="web/src/notes.ts"
const doc = new Y.Doc()

// What is in the column goes into the document: when it is opened, and
// whenever someone else's edit arrives. Applying the same state twice
// changes nothing.
const reading = client
  .reactiveQuery(db.select({ notes: tasks.notes }).from(tasks).where(eq(tasks.id, taskId)))
  .subscribe(([task]) => {
    if (task?.notes) Y.applyUpdate(doc, task.notes, 'arrived')
  })

// The person's own edits go into the column: an ordinary write of the
// whole document. Mofu sends only what the server does not have.
let waiting: ReturnType<typeof setTimeout> | undefined
let atLatest: ReturnType<typeof setTimeout> | undefined
const save = async () => {
  clearTimeout(waiting)
  clearTimeout(atLatest)
  waiting = atLatest = undefined
  // Awaited: a Drizzle query runs only once it is.
  await db.update(tasks).set({ notes: Y.encodeStateAsUpdate(doc) }).where(eq(tasks.id, taskId))
}
doc.on('update', (_update: Uint8Array, origin: unknown) => {
  if (origin === 'arrived') return
  // Two seconds after typing stops, and at least every ten.
  clearTimeout(waiting)
  waiting = setTimeout(save, 2_000)
  atLatest ??= setTimeout(save, 10_000)
})
```

What this costs, and does not cover:

- **The column grows with the edits made to it.** Yjs keeps a trace of
  what was deleted. This is the one place where something of the app's
  grows with edits and not with rows, and it is the app's choice
  ([What stays](/docs/architecture/invariants#what-stays)). A row is 2 MB
  at most ([Limits](/docs/architecture/tables#limits)), and the document
  is part of its row. One that has grown near that is begun again by
  [restarting the column](#restarting-a-column).
- **Each save is a row written**, and the server reads the whole
  document to merge into it. An app saves a document a moment after
  typing stops, not at every key: two seconds, and at least every ten,
  in the example.
- **A refused edit can go again.** One document cannot be told apart
  into what each save added. If the server's check refuses a save while
  a later save of the same notes waits, the later one carries both
  ([A column that merges](/docs/spec/device-state#a-column-that-merges)).
- **Cursors and who is present are not this.** They are relayed and not
  stored ([Presence and broadcast](/docs/architecture/presence-and-broadcast)).

## What is left room for

The protocol keeps room for two things that are hard to add once old apps
are in use:

- **More kinds of change.** A counter's addition is one kind beside "set
  this value", and what a merging column sends is another
  ([Columns that merge](#columns-that-merge)).
- **Messages that are relayed and not stored.** Cursors, "typing",
  presence ([Presence and broadcast](/docs/architecture/presence-and-broadcast)).

Lists are ordered by an ordinary column holding a sortable position, and
nested data is rows. Neither needs anything from Mofu. Text typed into
by several people, and lists reordered by several, are a document's work
([Columns that merge](#columns-that-merge)); a strategy of Mofu's own
for either is not planned for the first release.
