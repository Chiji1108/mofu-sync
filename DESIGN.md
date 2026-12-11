# Mofu Sync: design

Status: draft. Nothing here is implemented. **Open** (section 11) lists what
is still undecided; a few places say what must be tried before it can be
relied on.

## 1. What it is

Mofu Sync adds sync to an app that already keeps its data in SQLite.

- On the device, the app keeps using its own SQLite database through its own
  library (SeaORM, SQLiteData, Room). Mofu adds a few tables and triggers to
  that database and moves changes in and out of it.
- On the server, the app's sync actors keep the same tables in their own
  SQLite. A sync actor is a Cloudflare Durable Object, or anything shaped
  like one (section 7.1). Mofu runs inside them, puts changes in order and
  passes them on to every connected device.
- On both sides, Mofu adds no column to the app's tables. Everything it
  keeps (versions, marks, cursors) is in tables of its own, prefixed
  `mofu_`, and they are the same few however many tables the app syncs. The
  app's models need no field for sync. What Mofu does put on a synced table
  is its triggers, and the rules of section 3.3.

```mermaid
flowchart LR
    subgraph device [Device]
        app[The app]
        lib[Its data library]
        db[(The app's SQLite<br/>with Mofu's tables and triggers)]
        client[Mofu client]
        app --> lib --> db
        client <--> db
    end
    subgraph server [Server]
        worker[The app's Worker<br/>sign-in, which sync actor]
        subgraph actor [Sync actor]
            core[Mofu<br/>order, rules, versions]
            adb[(The actor's SQLite<br/>the same tables)]
            core <--> adb
        end
        worker --> core
    end
    client <-->|WebSocket| worker
```

The app brings its database, its sign-in and its rules for who may do what.
Mofu is the plumbing between the two SQLite databases. Each client is made
to sit inside one data library as that library's users expect: its table
declarations, its transactions, its way of telling the screen.

### What it is not

- **Not a database.** It does not replace the app's store or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not a CRDT.** Each sync actor decides the order of its own changes, so
  every device ends at the same state without one (section 5).
- **Not peer to peer.** Devices talk to the server only.
- **Not end-to-end encrypted.** The server holds the tables and checks what is
  written to them, so it reads the values. This is a property of the design,
  not something to add later.
- **Not for any server.** The server must be made of actors, each with its own
  SQLite (section 7.1). Mofu does not run on a shared database behind
  stateless handlers, and does not try to.
- **Not a history.** Mofu brings every device to the same latest state. What
  the values were on the way there is not kept or carried (sections 6.1 and
  7.3). An app that shows history keeps it in a table of its own.

## 2. The two things Mofu knows

- **Sync actor.** A stateful actor on the server that owns a SQLite
  database, decides the order of the changes made to it and keeps the
  connected devices in step with it. An app may have other actors that
  sync nothing; Mofu does not see those. To Mofu a sync actor is a named
  container. Whether it belongs to one
  person, a group or an organization is the app's business; the app chooses
  the names (`user:{id}`, `group:{id}`).
- **Identity.** An opaque string naming who is connected. The app's sign-in
  (Better Auth, anything) produces it and hands it to Mofu. Mofu never looks
  inside it.

Users, groups, organizations, members and roles are not Mofu's concepts. An
app that needs them keeps them in its own tables, which may themselves be
synced.

The clients' API spells the name out (`syncActor`). `actor` alone already
means something else in Swift.

From the start the design allows:

- one device connected to several sync actors at once (its own, and each group
  it is in);
- several identities connected to one sync actor, each under different rules.

Work that crosses sync actors (showing a person's days to their group) is the
app's: which rows, changed how, put where. Mofu gives it what makes the
passing sure (section 7.6).

## 3. Tables

### 3.1 Where the shape is written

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
whole has to be tried on a Durable Object before it is promised (section 11).

### 3.2 Telling Mofu, and the check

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
  the server has none (section 3.4);
- tables not named to Mofu are ignored on both sides.

Two things beside the shape are compared, because a device must know them:
which columns each side holds as counters (section 5.2), and which tables
each side holds as paged (section 3.6).

### 3.3 What a synced table must hold to

Mofu takes rows the app wrote, so synced tables carry a few rules. Tables that
are not synced carry none. The check enforces the ones it can see.

- **The key is one column and is made on the device.** A random id, not a
  counter: two devices would give the same number to different rows. A fixed
  name (a setting's name) is fine too; two devices that make the same row
  then merge into one.
- **A key is never used again** for a different row. A deleted row does not
  come back for as long as the delete is remembered (section 5).
- **A column added later is nullable or has a default**, the same on both
  sides. An older app inserts rows without it (section 3.5).
- **Promises between rows can break for a moment.** Columns merge one by one
  and rows arrive one by one, so a row can arrive before the row it points
  to. Synced tables do not enforce foreign keys against each other, and a
  uniqueness rule other than the key will reject one of two honest devices.
- **A counter is an integer column, not null, with a default of 0**
  (section 5.2).
- **A row does not move between sync actors.** Moving is a delete in one sync
  actor and an insert, under a new key, in the other.

### 3.4 One device, many sync actors

A group's sync actor holds one group's rows. A device holds the rows of every
group it is in, in one table. So on the device each synced table says which
sync actor a row belongs to: either a column holds it, or the whole table
belongs to one fixed sync actor (the person's own). The app says which when it
names the table to Mofu.

Everything Mofu keeps on the device is kept per sync actor.

### 3.5 Changing the tables later

An app's tables change as the app grows, and at any moment some devices run
an older version of the app than others. So a change is made in an order
that every version in use can live with.

- **The server changes first.** A new server is deployed, then the apps that
  need it. A sync actor never meets a table or column it does not know.
- **Adding is free.** A new table, or a new column that is nullable or has a
  default, can be added at any time. Older apps neither send it nor keep it
  (section 6.6).
- **Removing takes two steps.** First an app is released that no longer
  uses the column or table, while the server keeps it; a column that older
  apps must still be able to leave out is nullable or has a default. When
  the server no longer takes the older apps' schema number, it removes the
  column or table.
- **Nothing is renamed or retyped in place.** A new column is added, the
  values are copied on the server by a write through Mofu (section 7.3),
  and the old column is removed as above. Some device always holds the old
  name; there is no moment at which all of them can switch. In the same
  way a column does not become a counter, or stop being one.
- **The key does not change.** A table that needs another key is a new
  table.

How a device and a sync actor carry this out is in sections 6.7 and 7.4.

### 3.6 Tables too large to hold whole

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
actor for them (section 4). A table that is not synced at all is simply not
named to Mofu.

## 4. Who may do what

The app writes the rules in plain TypeScript. Mofu calls them at the right
moments and enforces the answer.

- **Connecting.** When a device connects to a sync actor, Mofu asks the app
  whether this identity may, and whether it may write. The app answers from
  its own tables (a `members` table in the same sync actor is the usual
  place).
- **Reading is per sync actor.** An identity that may connect receives every
  synced row of the sync actor. What must not be seen by everyone in a sync
  actor belongs in another sync actor.
- **Writing.** For each change, Mofu calls the table's check with the
  identity, the change and the current row. The check accepts, rejects, or
  accepts with corrected values (a name cut to its limit). The rule for
  changes that met (section 5.1) is applied first, so the check sees the
  change as it would be written. Because it runs
  for every change, a member who lost the right to write is refused from
  that moment on.
- **A rejected change is not applied.** The device that sent it is told, and
  given the server's value so it can put its copy back.
- **Turning someone away.** The app can tell Mofu to close an identity's
  sockets (a member was removed). Nothing more is sent to them. What their
  device already holds stays there; Mofu cannot take it back, and an app
  must not count on it.

The checks run inside the transaction that applies the change, so they are
ordinary synchronous functions over the sync actor's own tables. A rule that
needs the network is settled before the device connects, or kept in a table.

There is no policy language and no engine that walks relations. A rule is a
function, so it can say anything and is tested like any other code.

## 5. When two changes meet

The server decides, column by column, in the order it took the changes.

- **Per column, the change the server took later stays**, unless the app
  has said otherwise for that column (section 5.1). The device's clock is
  not used. A change made offline at 10:00 and delivered at 12:00 wins over
  one made and delivered at 11:00. That is the rule, not an accident of it.
- **Columns are independent.** Two devices changing different columns of one
  row both keep their change.
- **A delete stays.** The app deletes a row with an ordinary `DELETE`. Mofu
  remembers that the key was deleted, in its own table. Later changes to
  that key are dropped, and the device that sent them is told the row is
  gone.
- **An update never makes a row.** Inserting and updating are different
  changes. An update to a row the server does not have is answered "gone",
  so nothing half-made appears whatever the server has forgotten.

**Deletes are remembered for a period the app sets**, 90 days unless it
says otherwise, or for good. The server forgets a delete when it is older
than the period and every device seen within the period has received it.

- A device that was away for longer takes the whole sync actor again. Its
  own unsent changes are kept.
- The promise to the app: nothing younger than the period brings a deleted
  row back. An insert older than that, never sent until now or restored
  from an old copy of the database, makes the row again, because the server
  can no longer tell it from a new row. A shorter period saves room and
  rows written; a longer one widens the promise.

The rules are in PROTOCOL.md, section 2.1.

### 5.1 A rule for each column

Mofu can tell when two changes really met. Both sides keep a version for
every column of every row: the server's count at the change that last set
it. With each column a device sends, it says which version its edit was made
on. If the server's version of the column is newer, someone else changed it
in between, and the two edits were made without sight of each other. That is
a conflict, and the app says, column by column, what happens then:

| Rule | On a conflict | For |
| --- | --- | --- |
| last (the default) | the arriving value is written | most columns |
| reject | the value the server holds stays; the device is told and given it | who a task is assigned to; a slot being booked |
| a function | the app's function is given the value held and the value arriving, and returns the value to keep | a document merged by Yjs or the like |

- **Without a conflict the value is simply written**, under every rule.
- **The rule lives on the server only.** A device sends the same thing
  whatever the rule is, and writes back whatever the server settled on. A
  rule can be changed without releasing the app.
- **The device keeps the versions; that is Mofu's work, not the app's.**
  They sit in Mofu's own table beside the app's and are written with every
  value received. They are the server's numbers, so no device clock is
  involved, and they make the test exact whenever the edit was made, even
  halfway through catching up.
- **Mofu does not implement a text CRDT.** A column under a function holds
  the document as the library stores it; the server merges; the device is
  handed the merged value to fold into the document it has open.
- **A rule about what the row holds is a check**, not one of these: "no more
  than ten members", "a booked slot cannot be booked". The check (section
  4) reads the tables and rejects. These rules are only about who had seen
  what.

### 5.2 Counters

A counter is a column that is added to. Two devices that each add one have
added two.

- **The app writes an ordinary update** (`SET likes = likes + 1`). The
  trigger sees the value before and after and records the difference. The
  device sends the sum of the differences and the server adds it. Counters
  do not conflict.
- **Both sides must know the column is a counter**, because what is sent
  changes. The app says so on the server and when it names the table on the
  device, and the check compares the two (section 3.2).
- **Every change a device makes to a counter is an addition.** Setting it
  to 0 sends "minus what it was"; if someone added one meanwhile, one is
  left. Only the server, writing through Mofu (section 7.3), can set a
  counter to a value.
- **What the screen shows** is the server's value plus what this device has
  added and not yet had answered. Mofu keeps the column at that.

**Rows are often the better counter.** Where each thing counted means
something on its own, a row for each is simpler and says more: one row per
person and post for a like, one row per device and day for usage. Each row
has one writer, nothing conflicts, and the count is a `SUM`. A counter
column is for a number with no such rows behind it.

### 5.3 What is left room for

The protocol keeps room for two things that are hard to add once old apps
are in use:

- **More kinds of change.** A counter's addition is one kind beside "set
  this value". Others can follow, such as an update to a document sent as
  the part that changed, not the whole.
- **Messages that are passed on and not stored.** Cursors, "typing",
  presence.

Lists are ordered by an ordinary column holding a sortable position; sets and
nested data are rows. Neither needs anything from Mofu.

## 6. On the device

Mofu is given the database the app already has open. It creates its own
tables, prefixed `mofu_`, in it.

### 6.1 Taking the app's changes

For each synced table Mofu creates triggers. When the app writes a row in the
ordinary way, the trigger records it in the same transaction. The app's write
and the record commit together or not at all, whichever library made the
write.

**Waiting changes are marks; a sent batch is values.**

- A trigger records that a row was inserted, that these columns of a row
  were updated, or that a row was deleted. It records no value. Several
  edits to one field are one mark, and nothing is stored twice.
- One thing rides on a mark: for a counter, how much has been added
  (section 5.2).
- Beside the marks Mofu keeps the version of every column it has received
  (section 5.1), packed by the row as the server packs them (section 7.3).
  A column the app has edited and not yet had answered keeps
  the version it was edited on, because nothing received is written over
  it.

When Mofu itself writes (applying what the server sent), a flag in its own
table tells the triggers to record nothing. The flag is set and cleared
inside Mofu's write transaction. SQLite lets one transaction write at a
time and shows no other connection what is uncommitted, so no write of the
app's can run under the flag.

### 6.2 Sending

- Each batch has a number, counted up per sync actor. The server remembers the
  last number it applied for each client and applies a batch once, however
  often it is sent.
- One batch is in flight per sync actor at a time. The server's answer says,
  per change, whether it was applied, and carries the values the server holds
  for those columns. Mofu writes those back unless the app has changed the
  column again. That is how a corrected or rejected change returns to the
  device.
- If the answer is lost, the device learns on reconnecting that the batch was
  applied and is given the answer again, before it takes any newer changes.
- Marks and the batch survive the app being closed. A change is lost only if
  the database is.

### 6.3 Receiving

- The device keeps, per sync actor, how far it has received (a cursor). On
  connecting it sends the cursor and gets everything after it, read from the
  sync actor at one moment.
- Received changes and the new cursor are written in one transaction.
- A received value for a column the device has itself changed and not yet had
  answered is skipped: the answer to its own change will carry the settled
  value. A counter is not skipped: the received value is written with this
  device's unanswered additions on top.
- Columns of the device's table that are not synced are never touched, except
  that a row deleted elsewhere is deleted whole.
- If the server is not the one the device last spoke to, the device takes the
  whole sync actor again.
- For a paged table (section 3.6) the device also keeps which stretches of
  it are whole, and received changes to rows outside them are passed over.

### 6.4 Turning sync on where there is already data

An app may gain sync after its users have data (an update that adds it), or a
person may sign in on a second device that already has some.

Rows that were there before Mofu's triggers have no marks and would never be
sent. So when a table is first joined to a sync actor, the app chooses:

- **keep**: every row already there is marked as inserted and goes to the
  sync actor, where it merges with what the sync actor has (section 5);
- **replace**: the rows already there are removed and the sync actor's are
  taken.

Mofu never does either without being told.

### 6.5 Noticing

Triggers make sure nothing is missed. They do not tell anyone.

- **The screen.** Mofu writes through the app's own database, so the app's
  library notices as it would any write. With SQLiteData that database is the
  GRDB writer `@FetchAll` already watches. With Room it must be checked that
  writes made this way reach a `Flow`; if they do not, Mofu tells Room which
  tables changed.
- **Mofu itself.** A commit on the app's connection wakes the sender. How
  that hooks into a connection the app owns differs by library and is part of
  each client's work.
- **Other processes** (a widget, an app extension) write through their own
  connection, which Mofu does not hear. Their marks are in the table all the
  same; Mofu sends them when it next looks (on coming to the front, on a
  platform notification). Late, never lost.

### 6.6 Old and new versions of the app

- The app declares a schema number for its synced tables.
- A device does not write columns it does not know, so an old app cannot wipe
  a new column.
- A device that receives a column it does not know drops it. When the app is
  updated and its schema number rises, Mofu takes every sync actor again from
  the start, so the dropped values arrive.
- The server names the oldest schema number it still takes; older apps are
  told to update.

### 6.7 When the app changes its tables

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
  for everyone are changed once, on the server (section 3.5).
- **Marks for what is gone are dropped**: a removed column's, a removed
  table's.
- **A table the app stops naming** loses its triggers and marks. The table
  and its rows are the app's, and stay.

## 7. On the server

Mofu runs inside the app's actors. It does not create actors or databases of
its own.

### 7.1 What the server must be

Mofu needs four things from where it runs:

- one writer per sync actor, so the order of changes is simply the order they
  were applied;
- a SQLite database that belongs to that writer;
- writes that commit together;
- WebSockets that stay open while the writer sleeps.

Cloudflare Durable Objects give all four and are the first, and for now the
only, host. Rivet Actors appear to give the same four; nothing has been built
or tried there.

The server is therefore in two parts, as the clients are:

- **The core** (`@mofu-sync/server`) orders, keeps versions, applies a batch
  once and calls the app's checks. It depends on two things only: "run SQL in
  a transaction" and "send to a socket". It imports nothing from a host, so
  the protocol's vectors run against it in Node.
- **A binding** (`@mofu-sync/cloudflare`) joins the core to a host: its
  SQLite, its sockets, its way of sleeping.

No more is abstracted than those two things until a second binding is
actually written.

### 7.2 Inside a Durable Object

A sketch, to show where the app's code goes; names are not settled.

```ts
export class GroupActor extends DurableObject {
  mofu = mofu(this.ctx, {
    schema,                                   // the Drizzle tables
    forgetDeletesAfter: days(90),             // or "never"
    changed: (changes) => tellOthers(changes), // after each commit
    connect: (identity, db) => memberOf(db, identity) ? "write" : null,
    tables: {
      members:  { write: (identity, change, db) => ownerOnly(db, identity, change) },
      messages: {
        sync: paged({ pageSize: 50 }),
        write: (identity, change) => trimmed(change),
      },
      tasks: {
        columns: {
          assignee: { conflict: "reject" },
          notes:    { conflict: (held, arriving) => mergeDoc(held, arriving) },
          votes:    counter(),
        },
      },
    },
  });

  fetch(request: Request) {
    return this.mofu.fetch(request, { identity: identityOf(request) });
  }
  webSocketMessage(ws: WebSocket, message: ArrayBuffer) {
    return this.mofu.webSocketMessage(ws, message);
  }
}
```

### 7.3 What Mofu does there

- **Orders.** Each applied change gets the sync actor's next version.
- **Keeps a version per column** of each row, in its own table beside the
  app's, and the keys that were deleted.
- **Applies a batch once**, by the client's batch number. Ordering, the
  app's checks, the app's tables, the versions and the record of the batch
  are one transaction.
- **Answers** the sender and **passes the change on** to every other socket,
  after the transaction has committed.
- **Sleeps.** Sockets are hibernating ones; keepalives are answered without
  waking the actor.
- **Shakes hands** on protocol and schema versions, and tells a device to
  start over when it must.

**State, not a log.** To answer "everything after cursor N" the server
selects the columns whose version is greater than N and reads their current
values from the app's tables, all in one reading. Nothing grows with the
number of edits; the record of deleted keys is cut back as section 5 says.

**Mofu's records are packed by the row.** A Durable Object is billed by the
row written, and holds 10 GB at most. So Mofu keeps one record for each row
of the app's, not one for each column: the version at which the row was
made, and the versions of only those columns changed since, packed into one
value. A row that was inserted and never edited costs its key and one
number. An update to five columns of a row writes one record of Mofu's
beside the app's one, not five. This is decided now because changing it
later would rewrite every record in every sync actor, at the same price.

**The app's own writes go through Mofu.** A scheduled job, or a call from
another actor, changes a synced table by calling a function of Mofu's, which
gives the change a version and passes it on like any other. A plain SQL write
to a synced table on the server would reach no device.

**The app is told, and can ask.** Two more things are open to the app's
code in a sync actor, both needed for section 7.6:

- after a batch has committed, Mofu calls a function of the app's with what
  changed;
- the app can ask Mofu for everything changed after a version, in tables it
  names. It is the reading a device catches up from, so it costs nothing
  kept.

### 7.4 When the tables change

There is no moment at which every sync actor is migrated: there may be very
many, and most are asleep.

- **A sync actor changes its tables when it next wakes.** The app runs its own
  migration there, as Durable Objects already do, before Mofu is given the
  tables.
- **Mofu then makes its own records match.** It drops the versions it kept
  for a column or table that is gone. A new column needs none: every row
  holds the default, as it does on every device, and the column gets a
  version when someone first sets it.
- **The oldest schema number a sync actor takes is the app's to raise.** It is
  raised before a column or table is removed, so that no app still sending
  it can connect.

### 7.5 What it costs to run

Mofu is built to be cheap to run before it is built to be fast to sync. The
person at the screen is served by the device's own SQLite, so whether a
change reaches the server in 50 ms or in half a second is not felt. What the
server writes and keeps is paid for by whoever runs the app, every month,
for every user. So where the two pull apart, Mofu gives up speed of sync
for fewer rows written, less kept, and less time awake.

What that decides:

- **Few rows written for each change.** One packed record of Mofu's beside
  the app's row (section 7.3), not one per column.
- **Changes sent together.** A device gathers what the app wrote over a
  short moment into one batch, so many edits wake the sync actor once and
  write one record of the batch. How long it gathers is the app's to set; a
  chat wants it short.
- **Asleep whenever nothing is said.** Sockets hibernate, and keepalives
  are answered without waking the sync actor.
- **Nothing kept that grows with edits.** State, not a log; deletes and
  kept answers are forgotten after the period (section 5).
- **Not everything sent to everyone.** A paged table sends a page, not the
  table (section 3.6).

What is not given up: the speed of the app's own writes on the device, and
that every device ends in the same state.

These are claims until measured. The numbers Mofu will publish, and the
ones a change to Mofu is judged by:

| Measure | What is counted |
| --- | --- |
| rows written per change | the server's rows written for one change of the app's, and for one batch |
| room per row | Mofu's bytes kept beside the app's, on the server and on the device |
| bytes per change | what crosses the wire for one changed value |
| cost of a million changes | at Cloudflare's prices, with what makes it up |
| cost of a write on the device | the app's write with Mofu's triggers against without |
| time to agree | from one device's write to another device holding it |

### 7.6 From one sync actor to another

Some rows of one sync actor must show in another: a person's shifts in
their group's table. What to show, and in what form, is the app's rule.
Getting it there without loss, and without doing it twice, is the same
problem as syncing a device, and the same answer serves: the receiver
remembers how far it has taken, and asks for what came after.

1. A change commits in the person's sync actor. Mofu tells the app's
   function.
2. The app tells each group's sync actor concerned that there is news,
   and notes in a table of its own which of them it has yet to reach. An
   alarm tries those again.
3. The group's sync actor asks the person's for everything after the
   version it last took.
4. The app makes of it what the group should hold and writes that through
   Mofu, together with the new version it has taken, in one transaction.
   The group's devices receive it like any change.

```ts
// in the person's sync actor
changed: (changes) => tellGroups(this.ctx, changes),

// called by a group's sync actor
shiftsSince(version: number) {
  return this.mofu.since(version, { tables: [shifts] });
}

// in the group's sync actor
async pull(person: string) {
  const from = takenFrom(this.db, person);
  const news = await personActor(person).shiftsSince(from);
  this.ctx.storage.transactionSync(() => {
    this.mofu.write(asGroupRows(person, news.changes));
    setTakenFrom(this.db, person, news.version);
  });
}
```

Nothing is lost if a step fails: the group asks again from the version it
holds, and taking the same changes twice writes the same rows. A version
older than what the person's sync actor still remembers of its deletes
(section 5) is answered with everything, as a device would be.

Mofu does not copy tables between sync actors by itself. A copy that is
"these rows, for as long as that is shared" is a condition, and conditions
are the app's (section 3.6).

Where the device can do it, it may be simpler there. A device is connected
to the person's sync actor and the group's alike, so the app can write the
person's row and the group's copy in one local transaction, and Mofu syncs
each to its own sync actor. That works offline and needs no call between
actors. It does not cover changes made on the server, nor a device running
an older app.

## 8. On the wire

One WebSocket per device and sync actor. [PROTOCOL.md](PROTOCOL.md) says what
is sent and what each side does on hearing it.

Mofu's own messages are protobuf, generated for each language with `buf`.
That is the only schema language in the project and the app never sees it.

The protocol is a document with test vectors that every implementation runs.
No implementation is the reference. A client depends on nothing but "run
SQL" and "run a transaction", so one for another SQLite library or another
language can be added by anyone.

## 9. Packages

| Where | Name | Sits inside |
| --- | --- | --- |
| npm | `@mofu-sync/server` | nothing: the server's core, apart from any host |
| npm | `@mofu-sync/cloudflare` | Durable Objects, with Drizzle tables |
| npm | `@mofu-sync/check` | CI: the check of section 3.2 |
| npm | `@mofu-sync/better-auth` | Better Auth: its session becomes the identity |
| crates.io | `mofu-sync` | nothing: the Rust client's core |
| crates.io | `mofu-seaorm` | SeaORM and its entities |
| Swift | `MofuSQLiteData`, from this repository | SQLiteData and its `@Table` |
| Maven | `dev.mofusync:mofu-room` | Room and its `@Entity` |

`MofuSQLiteData` writes through the GRDB database that SQLiteData hands the
app, so its insides are GRDB. Its API is SQLiteData's all the same. A package
for apps that use GRDB alone can be cut out of it when someone needs one.
`mofu-seaorm` stands the same way to sqlx, which SeaORM sits on.

`@mofu-sync/better-auth` is optional and uses only what any app can use.
Mofu still takes an opaque identity from whatever sign-in the app has
(section 2); this package is the wiring for one common choice. It turns a
Better Auth session into the identity before a request reaches a sync
actor, gives a device a way to open its WebSocket as that session, and
turns an identity away when Better Auth says the session or membership has
ended. Packages for other sign-ins can stand beside it.

The three clients (`mofu-seaorm`, `MofuSQLiteData`, `mofu-room`) have one
API: the same calls, with the same names and the same meaning, written the
way each language writes them. All three are called asynchronously, as
their libraries are. Where a language cannot say something (Room has no
typed way to point at a column, so it takes a name), that client differs
there and nowhere else.

One repository holds all of it, so a change to the protocol changes every
language in one pull request:

```
PROTOCOL.md  DESIGN.md
vectors/         what every implementation is tested against
packages/        npm
crates/          Rust
swift/           Swift sources
kotlin/          Android
Package.swift    at the root, where Swift looks for it; points into swift/
mise.toml        tool versions, and tasks that run across the languages
```

- Each language is built with its own tool (pnpm, cargo, SwiftPM, Gradle)
  and works without mise. mise pins the versions and gives one name to
  "test everything".
- Each package has its own version and its own tag (`server-v1.2.3`). Tags
  that are a bare version (`1.2.3`) are the Swift package's, since SwiftPM
  reads those. What the packages share is the protocol's version.
- CI runs the languages whose folders changed, and all of them when
  `PROTOCOL.md` or `vectors/` did.

## 10. Order of work

1. The protocol and its vectors (PROTOCOL.md, section 11).
2. The client API, written down for all three languages before the first
   client is built, so that the first does not settle what the others
   cannot follow.
3. `@mofu-sync/server`, `@mofu-sync/cloudflare`, `@mofu-sync/better-auth`
   and `mofu-seaorm`, with one identity per sync actor. First used by
   Deadlock字幕 (Rust only, small data, sync not yet released).
4. `MofuSQLiteData` and `mofu-room`.
5. Paged tables.
6. Several identities per sync actor, several sync actors per device, turning
   someone away. Pochical moves over last: it has users, and its clock-based
   ordering is replaced by the rule of section 5 when it does.
7. A thin browser client (connects, keeps rows in memory, writes straight
   through; not local-first) when Pochical gets a web version.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite) and bindings for other hosts (`@mofu-sync/rivet`) wait until
someone needs one.

## 11. Open

- Whether every 64-bit integer survives the server, or the first version
  takes only integers a JavaScript number holds exactly (section 3.1).
- Whether Room sees Mofu's writes without being told (section 6.5).
- Whether a commit can be heard on the sqlx connections SeaORM hands out
  (section 6.5).
- Whether several rows the app wrote in one transaction can be made to
  arrive together or not at all.
- What Mofu's writes cost on a Durable Object, measured: rows written for
  each change and each batch, and whether an index over the newest version
  of each row earns its extra write (it saves reading every record when a
  device catches up; reads cost a thousandth of writes).
- What the triggers cost the app's writes on a device, measured, before the
  first client is built.
- Read rules finer than a whole sync actor. Not planned; see the end of
  section 3.6.
- Files (pictures and other large values). Left to the app in the first
  version: it keeps them where it likes and syncs a reference.
- The rest of PROTOCOL.md's own list.
