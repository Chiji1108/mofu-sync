---
title: Conflict resolution
---

The server resolves conflicts column by column, in the order it accepted the changes.

- **Per column, the change the server accepted last wins**, unless the app
  sets another strategy for that column ([Column strategies](/docs/architecture/conflicts#column-strategies)). The device's clock is
  not used unless the app asks for it. A change made offline at 10:00 and delivered at 12:00 wins over
  one made and delivered at 11:00. That is the rule, not a side effect of it.
- **Columns are independent.** When two devices change different columns of
  the same row, both changes are kept.
- **A delete wins.** The app deletes a row with an ordinary `DELETE`. Mofu
  records a tombstone for the key in its own table. The server drops
  changes made without knowledge of the delete, and tells the device that
  sent them that the row is gone.
- **A re-created row is a different row.** The key identifies which row the
  app means. A **generation**, a few random bytes that Mofu generates on
  each insert and stores on the app's behalf, identifies which life of that
  row. An insert from a device that knew of the delete starts a new life
  under the same key. An update or a delete names the life it was made on,
  so an edit to the old life never lands on the new one. The device
  generates the generation, not the server: a row created offline can be
  edited, deleted and re-created before the server has heard of it.
- **An update never creates a row.** Inserts and updates are different
  changes. The server answers an update to a row it does not have with
  "gone", so no partial row appears, whichever tombstones have expired.

**The server remembers deletes for 90 days.** A tombstone expires once it is
older than that.

- The guarantee to the app: nothing younger than 90 days brings a deleted
  row back. An insert older than that, whether it was never sent until now
  or was restored from an old copy of the database, re-creates the row,
  because the server can no longer tell it apart from a new row.

**A device that has been away longer than that does a full resync of the sync actor**, because it might hold a row whose
delete it would never be told about. Its own unsent changes are kept.

The rules are in [the protocol](/docs/spec), under [Tombstone expiry](/docs/spec/actor-state#tombstone-expiry).

## Column strategies

Each synced column has a **strategy** that determines how it syncs. By
default, a column is a value that the last write to arrive replaces. Any other strategy is set on the table, under `columnStrategies`:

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

Every change passes through one server, in one order. So a strategy does
not have to be a CRDT, and most are far simpler. Each needs only what the
server cannot provide. Strategies fall into three kinds, by what a device
sends:

| Kind | Device sends | Strategies | What every client needs |
| --- | --- | --- | --- |
| **Value** | the written value, the version it was written on, and the time of the write | the default, or `resolve`: `.rejectConflict()`, `.latestEdit()`, `.first()`, `.max()`, `.min()`, `.any()`, `.all()`, or a function the app supplies | nothing specific to the strategy: a value is a value |
| **Operation** | what the write did | `counter()`, `set()`, `map()` | Mofu's own code for the strategy, which every client includes |
| **Payload** | part of a document, in a library's format | `yjs()`, or the app's own format (`custom()`) | the library, in the client's language |

A strategy has three parts, each with a different owner:

- **Representation**: what a device records for a write and sends. The
  device and the server must agree on it, so it is part of the sync contract
  ([The sync definition](/docs/architecture/definition)).
- **Compaction**: how a device combines writes before sending them. It
  follows from the representation and never loses anything: amounts add
  up, a document's edits become one payload, and **values are not combined
  at all**. Every write of a value is sent, in order.
- **Resolution**: what the server does with an arriving value. It belongs
  to the server alone. No device is told the resolution, and it can change
  without a client release.

This last split is what a central server makes possible. A device does not
need to know that a column keeps the greater of two values. It sends
70, then 30; the server keeps 70; the confirmed row shows 70.

### Values, and how they are resolved

Mofu can tell when two changes actually conflict. Both sides keep a version
for every column of every row: the server's counter at the change that last
set the column. With each value a device sends, it states which version its
edit was made on. If the server's version of the column is newer, someone
else changed the column in between, and neither edit was made with knowledge
of the other. That is a **conflict**.

| Strategy | The server writes | Use case |
| --- | --- | --- |
| default | the arriving value | most columns |
| `resolve.rejectConflict()` | the arriving value, unless there is a conflict: then the current value stays, and the device is notified | who a task is assigned to; booking a slot |
| `resolve.latestEdit()` | the arriving value, unless there is a conflict and the current value was edited later: then the current value stays, and the device is notified | values that several people, or one person's devices, set while offline, where the most recent edit should win |
| `resolve.first()` | the arriving value, only if the column is null | who took a request; when an invitation was accepted; who a message is from |
| `resolve.max()`, `resolve.min()` | the greater, or the lesser, of the current value and the arriving value | how far someone has read; the earliest time seen |
| `resolve.any()`, `resolve.all()` | true if either is; true only if both are | done, once done; allowed, as long as no one objects |
| `resolve(function)` | what the app's function returns, unless it rejects the write | anything else the app can express as a function of two values |

All of these are the same thing: **a function of the current value, the arriving value and whether they conflict, which returns the value to store
or rejects the write.** `resolve` takes a function the app supplies, and the named ones on it are built in. `latestEdit` is the
exception: it needs the time of each edit, which the server stores for the columns that ask for it.

- **A resolution runs on every write, conflict or not.** Writing 30 over a
  50 the device had seen is not a conflict, and under `max()` the column
  still holds 50.
- **Applied does not mean changed.** The server answers that write
  *applied*: it resolved the write. Nothing was written, so the column
  gets no new version, no one is notified of a change, and no other device
  hears of it. The device that sent the write still gets an answer, and
  shows 50 again.
- **A device shows what its app wrote until the server answers.** It
  does not know the resolution and does not guess. For a moment it
  shows 30.
- **The server's own writes are not resolved.** Code in the sync actor
  that sets a `max()` column to 0 sets it to 0. That is an update like
  any other, and it does not undo writes still in transit: a device that
  wrote 40 while offline will raise the column again. To start over,
  restart the column ([Restarting a column](#restarting-a-column)).
- **An app-supplied function is written where the column is named**, alongside the other strategies. It still
  belongs to the server alone: the code generated for devices contains none of it.

  ```ts
  columnStrategies: { priority: resolve(({ current, incoming, conflict }) => (conflict ? Math.max(current, incoming) : incoming)) }
  ```

  The function receives only values, and must return the same result for
  the same inputs. Who is writing, and what else the database contains,
  are questions for the check ([Access control](/docs/architecture/access)): the check applies to
  a row, and a resolution applies to a column.
- **The device stores the versions; that is Mofu's job, not the app's.**
  They live in Mofu's own table alongside the app's tables and are written
  with every value received. They are the server's numbers, so no device
  clock is involved in detecting a conflict, and they make the test exact no matter when the edit was made, even
  partway through catching up.
- **Mofu does not implement a text CRDT.** A column can hold one that a
  library implements ([Columns that merge](#columns-that-merge)).
- **A rule about what the row contains is a check**, not a resolution: "no more
  than ten members", "a booked slot cannot be booked". The check ([Access control](/docs/architecture/access)) reads the tables and rejects. Resolutions concern only one column's values.

### The value given first

Under `first()`, a column is filled once. Later writes from devices change nothing.

```ts
// In `requests`: null until someone takes it.
columnStrategies: { takenBy: resolve.first() }
// In `messages`: never null, so it is whoever made the row.
columnStrategies: { author: resolve.first() }
```

- **First means first to reach the server**, just as *last* does by default. For the
  earliest by a clock, use `min()` on a time.
- **Null is not a value.** It is what the column holds until it is filled, and a device that writes null
  to a filled column does not clear it. Every other value counts, including 0 and the empty string.
- **So a column that is never null keeps the value its row was created with.** No device changes it, and no
  separately named strategy exists for that.
- **It is not `rejectConflict`.** `rejectConflict` refuses a write made without knowledge of the current value, and
  accepts one made with knowledge of it. `first()` accepts neither.
- **The device that came second is answered *applied***, as under `max()`, and shows the value
  that won. If the app must be told that the write was refused, use a check for the row, or
  `resolve` for the column:

  ```ts
  columnStrategies: { takenBy: resolve(({ current, incoming }) => (current === null ? incoming : reject('someone has taken it'))) }
  ```
- **The server can still change the column**, as it can any column: a server write hands a request back, or
  the column is restarted.

### The edit made last

By default, the last change to arrive wins. `latestEdit` picks the change
that was *made* last, for a column where people work offline for long periods.

- **The clock is consulted only in a conflict.** An edit made with knowledge
  of the current value wins, whatever its device's clock says. Between two
  edits made without knowledge of each other, only a clock can say which was
  later.
- **It does not guarantee the true order.** A device whose clock is behind
  loses conflicts it should have won, and one whose clock is ahead wins some
  it should have lost. Where that is unacceptable, `rejectConflict` asks the person.
- **No edit is in the future.** The server treats no edit as later than the
  moment it arrives. So an edit from a clock that is far ahead counts, at
  worst, as it would by default: as made when it arrived.
- **Writing the same value again counts.** Bob sets the shift to *day* at 12,
  not knowing that Alice did so at 10. The value is unchanged and the
  edit is later, so Dave's *night* at 11 loses.
  A device that already shows *day* and writes *day* has changed nothing,
  and nothing is sent.
- **The time goes to the server and no further.** Every write of a value is
  sent with its time, whatever the column's strategy, so a column can
  switch to this strategy without a client release. The server stores the
  time only for columns that ask for it, and sends it to no device.
- **It is not a hybrid logical clock.** Those let devices without a server
  order what they have seen of each other. The versions above
  already provide that, exactly.

### Sets and maps

A set is a column that holds a JSON array, and a map is a column that holds
a JSON object. The app writes the whole column, as it writes any other.

- **The device sends what the write did**: the elements it added and
  removed, the keys it set and removed. Two people who each add a tag
  have added two tags; neither write undoes the other.
- **The server applies them in the order they arrive.** If one person
  removes a tag and another adds it, whichever reaches the server last
  wins. Elements carry no metadata of their own, and nothing grows with
  the number of edits.
- **Rows are often the better set.** When an element is meaningful on
  its own, or a query asks for it, make it a row
  ([Counters](#counters) says the same of counts).

## Restarting a column

An update changes a column within its generation. Restarting a column
starts a new generation of it.

```ts title="server/workspace.ts"
// Votes begin again at 0: a vote cast before this, on a device still offline, is not counted.
restartVoting(taskId: string) {
  this.mofu.reset(tasks, { id: taskId }, { votes: 0 })
}
```

Resetting a high score for a new season, starting a vote over, replacing a
document with a template: in each case, writes made earlier must not come
back. An update cannot express that. After an update to 0, a counter still
accepts the +1 a phone made on the train, and a `max()` column still accepts
the 40.

- **Only code in the sync actor restarts a column.** A device updates.
- **It works the same for every strategy.** Before consulting any
  strategy, the server checks which generation of the column a write was
  made on. A write made on a generation that has ended is skipped, whether
  it is a value, an amount, an element or a merge payload. No strategy has
  its own rule for this.
- **Such a write is answered `reset`**, not `rejected`: nothing was wrong
  with it. The app is told that the write was `notSent`, and decides whether to make it again. Other columns
  of the same write are applied as usual.
- **A device stops showing the write when it hears that the column was
  restarted**, but
  removes nothing from its outbox: the server answers each write, sent
  or not, and only then does the write leave the outbox.
- **A restarted document is a new document.** The app's `Y.Doc` starts
  again from what the server put there. What a device typed into the old
  document is not merged into the new one.
- **A column restarted with its current value is still restarted.** Every
  device is told, because writes made earlier must stop counting.
- **A column that is never restarted costs nothing.** No generation is
  stored for it or sent with it.

A column's generation is the innermost of three nested scopes:

| Scope | Identified by | Ended by | A write made earlier is |
| --- | --- | --- | --- |
| The sync actor's history | actor id | the actor being a different one, or a contract the device no longer meets | handed back to the app at a reset |
| A row's life | row generation | delete | `gone` |
| A column's value | column generation | column restart | `reset` |

A write made on one generation never reaches another.

## Counters

A counter is a column that is added to. When two devices each add one, the
counter goes up by two.

- **The app writes an ordinary update** (`SET likes = likes + 1`). The
  trigger sees the value before and after and records the difference. The
  device sends the sum of the differences and the server adds it. Counters
  do not conflict.
- **Both sides must know the column is a counter**, because it changes what
  is sent. The app declares it once, on the server, and it is part of the definition every device receives
  ([Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check)).
- **Every change a device makes to a counter is an addition.** Setting it
  to 0 sends "minus its previous value"; if someone added one in the
  meantime, one remains. Only the server, writing through Mofu ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)), can set a
  counter to a value, and only restarting the counter shuts out additions made earlier
  ([Restarting a column](#restarting-a-column)).
- **The screen shows** the server's value plus what this device has
  added and not yet had confirmed. Mofu keeps the column at that value.

**Rows are often the better counter.** When each counted thing is
meaningful on its own, a row for each is simpler and carries more
information: one row per person and post for a like, one row per device and
day for usage. Each row has one writer, nothing conflicts, and the count is
a `SUM`. A counter column is for a number with no such rows behind it.

## Columns that merge

A counter is the simplest case of something more general: a column whose
changes merge instead of conflicting. A document that two people type into
is the other case that matters. Mofu does not know how to merge a document,
and does not need to. It needs two functions from a library that does:

| | A counter | A Yjs document |
| --- | --- | --- |
| The column holds | a number | the document's state, as bytes |
| **merge**: the current value with what arrives | add | Yjs's merge |
| **diff**: what a device sends | how much it added | what it has that the confirmed state lacks |

- **Merging must not depend on order, or on whether the same thing arrives
  twice.** Then nothing conflicts and nothing is resolved: the server
  merges what arrives into what it has, and gives the column a version
  as for any change.
- **The app writes the whole document to the column**, as an ordinary write.
  The trigger records that the column changed, not by how much: a
  trigger cannot compute a document's diff. When Mofu sends, it
  computes what the document has that the confirmed state lacks, and
  sends that. Without a `diff`, Mofu sends the whole document, which is
  correct but larger.
- **A device merges too.** The screen shows the confirmed document with
  the device's own unanswered edits merged in, by the same function
  ([Confirmed and pending](/docs/architecture/confirmed-and-pending)).
  So every client of an app needs the library in its language. A
  client without it leaves the column out of its table: it neither
  writes the column nor stores it. It never treats the column as a value,
  because that would overwrite one document with another.
- **Mofu is still not a CRDT.** The sync actor orders every change as
  before. A library merges one column's contents; nothing else
  changes.
- **The app chooses the format.** `@mofu-sync/yjs` is the one that is built, because
  the browser is built first and Yjs is native there. Any library that
  provides the two functions works, including Automerge
  ([Integrations](/docs/reference/integrations)).

In [the example app](/docs/build), a task's notes are a Yjs
document. In the schema, that takes one word next to the counter. Alice's browser gives Mofu the same library (`formats: [yjs()]`), and the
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

Costs and limits:

- **The column grows with the edits made to it.** Yjs keeps a trace of
  what was deleted. This is the one place where app data grows with edits
  rather than with rows, and it is the app's choice
  ([What stays](/docs/architecture/invariants#what-stays)). A row is 2 MB
  at most ([Limits](/docs/architecture/tables#limits)), and the document
  is part of its row. A document that has grown close to that is started over by
  [restarting the column](#restarting-a-column).
- **Each save writes a row**, and the server reads the whole
  document to merge into it. An app saves a document shortly after
  typing stops, not on every keystroke: in the example, two seconds after
  typing stops, and at least every ten.
- **A rejected edit can be sent again.** A document cannot be split into
  what each save added. If the server's check rejects a save while
  a later save of the same notes is waiting, the later save carries both
  ([A column that merges](/docs/spec/device-state#a-column-that-merges)).
- **Cursors and who is present are separate from this.** They are relayed and not
  stored ([Presence and broadcast](/docs/architecture/presence-and-broadcast)).

## Room for extension

The protocol leaves room for two things that are hard to add once old apps
are in use:

- **More kinds of change.** A counter's addition is one kind alongside "set
  this value", and what a merging column sends is another
  ([Columns that merge](#columns-that-merge)).
- **Messages that are relayed and not stored.** Cursors, "typing",
  presence ([Presence and broadcast](/docs/architecture/presence-and-broadcast)).

Lists are ordered by an ordinary column that holds a sortable position, and
nested data is rows. Neither needs anything from Mofu. Text that several
people type into, and lists that several people reorder, are jobs for a
document ([Columns that merge](#columns-that-merge)); a built-in Mofu strategy
for either is not planned for the first release.
