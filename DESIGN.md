# Mofu Sync: design

Status: draft. Nothing here is implemented. Sections marked **Proposal** are
this document's suggestion and have not been agreed; **Open** lists what is
still undecided. Everything else was decided before this document was written.

## 1. What it is

Mofu Sync adds sync to an app that already keeps its data in SQLite.

- On the device, the app keeps using its own SQLite database through its own
  library (rusqlite, SQLiteData, Room). Mofu adds a few tables and triggers to
  that database and moves changes in and out of it.
- On the server, the app's actors keep the same tables in their own SQLite.
  An actor here is a Cloudflare Durable Object, or anything shaped like one
  (section 7.1). Mofu runs inside those actors, puts changes in order and
  passes them on to every connected device.

The app brings its database, its sign-in and its rules for who may do what.
Mofu is the plumbing between the two SQLite databases.

### What it is not

- **Not a database.** It does not replace the app's store or its query API.
  Tables that are not synced, and columns the server never sees, live beside
  the synced ones, join with them and are written in the same transaction.
- **Not a CRDT.** Each space has one actor that decides the order, so
  every device ends at the same state without one (section 5).
- **Not peer to peer.** Devices talk to the server only.
- **Not end-to-end encrypted.** The server holds the tables and checks what is
  written to them, so it reads the values. This is a property of the design,
  not something to add later.
- **Not for any server.** The server must be an actor with its own SQLite
  (section 7.1). Mofu does not run on a shared database behind stateless
  handlers, and does not try to.

## 2. The two things Mofu knows

- **Space.** One actor: its tables and the order of the changes made
  to them. To Mofu a space is a named container. Whether it belongs to one
  person, a group or an organization is the app's business; the app chooses
  the names (`user:{id}`, `group:{id}`).
- **Identity.** An opaque string naming who is connected. The app's sign-in
  (Better Auth, anything) produces it and hands it to Mofu. Mofu never looks
  inside it.

Users, groups, organizations, members and roles are not Mofu's concepts. An
app that needs them keeps them in its own tables, which may themselves be
synced.

From the start the design allows:

- one device connected to several spaces at once (its own, and each group it
  is in);
- several identities connected to one space, each under different rules.

Work that crosses spaces (copying a row from a person's space into a group's)
stays outside Mofu: the app writes it as a call from one actor to another.

## 3. Tables

### 3.1 Where the shape is written

The server's table definitions are the source of truth. The first-class way to
write them is Drizzle, because the server is TypeScript and Drizzle
gives the types the app's checks are written against. Underneath, what Mofu
relies on is the SQLite table itself.

Each device declares the same tables in its own way: a Room entity, a
SQLiteData `@Table`, a `CREATE TABLE` in Rust. Nothing is generated across
languages.

Both sides are SQLite, so a table means the same thing on both and a value
needs no translation. What travels is a table's name, a row's key, a column's
name and a SQLite value (integer, real, text, blob or null). There is no
separate wire schema for the app's data.

### 3.2 The check

A check, not a generator, keeps the two sides in step.

- Each platform's tests open the database the app would create and write out
  the shape of its synced tables (name, columns, declared types, not-null,
  key), as SQLite reports it.
- `@mofu-sync/check` compares that with the server's definitions and fails CI
  when they differ.

The check knows the differences that are allowed:

- a device table may have columns the server does not (device-only columns);
- a device table has a column naming the space a row belongs to, where the
  server has none (section 3.4);
- tables not marked as synced are ignored on both sides.

### 3.3 What a synced table must hold to

Mofu takes rows the app wrote, so synced tables carry a few rules. Tables that
are not synced carry none.

- **The key is made on the device.** A random id, not a counter: two devices
  would give the same number to different rows.
- **A key is never used again** for a different row.
- **Promises between rows can break for a moment.** Columns merge one by one
  and rows arrive one by one, so a row can arrive before the row it points
  to. Synced tables do not enforce foreign keys against each other.

### 3.4 One device, many spaces

A group's actor holds one group's rows. A device holds the rows of
every group it is in, in one table. So on the device each synced table says
which space a row belongs to: either a column holds it, or the whole table
belongs to one fixed space (the person's own).

**Proposal.** The device declares this per table when it registers the table
with Mofu: `space: column("group_id")` or `space: fixed("user")`.

## 4. Who may do what

The app writes the rules in plain TypeScript. Mofu calls them at the right
moments and enforces the answer.

- **Connecting.** When a device connects to a space, Mofu asks the app whether
  this identity may, and whether it may write. The app answers from its own
  tables (a `members` table in the same actor is the usual place).
- **Writing.** For each change, Mofu calls the table's check with the identity,
  the change and the current row. The check accepts, rejects, or accepts with
  corrected values (a name cut to its limit).
- **A rejected change is not applied.** The device that sent it is told, and
  given the server's value so it can put its copy back.

There is no policy language and no engine that walks relations. A rule is a
function, so it can say anything and is tested like any other code.

**Open.** Reading is all or nothing per space in this draft: an identity that may
connect receives every synced row. Per-row or per-column read rules would
need the server to filter what each socket receives, and to send rows that
become visible later. Whether to design for that now is undecided.

## 5. When two changes meet

- **Per column, the change the server took later stays.** The device's clock
  is not used. A change made offline at 10:00 and delivered at 12:00 wins
  over one made and delivered at 11:00.
- **Columns are independent.** Two devices changing different columns of one
  row both keep their change.

**Proposal: deleting.**

- The app deletes a row with an ordinary `DELETE`. Mofu remembers that the key
  was deleted in its own table; the app's table keeps no mark.
- A delete the server took stays: later changes to that key are dropped, and
  the device that sent them is told the row is gone.
- A delete that arrives after a change to the same row deletes the row.

### 5.1 What is left room for

Only the rule above is built first. The protocol keeps room for two things
that are hard to add once old apps are in use:

- **A kind on every change.** Today the only kinds are "set these columns" and
  "delete this row". Later kinds apply a delta instead of a value:
  - adding to a number (counts);
  - a column merged by a function the app supplies on both sides. This is how
    collaborative text is meant to work: the column holds a Yjs (or similar)
    document, devices send updates, the server orders, merges and forwards
    them. Mofu does not implement a text CRDT.
- **Messages that are passed on and not stored.** Cursors, "typing", presence.

Lists are ordered by an ordinary column holding a sortable position; sets and
nested data are rows. Neither needs anything from Mofu.

## 6. On the device

Mofu is given the connection the app already has open. It creates its own
tables, prefixed `mofu_`, in the same database.

### 6.1 Taking the app's changes

For each synced table Mofu creates triggers. When the app writes a row in the
ordinary way, the trigger records, in the same transaction, which columns of
which row changed. The app's write and the record commit together or not at
all, whichever library made the write.

When Mofu itself writes (applying what the server sent), a flag in its own
table tells the triggers to record nothing.

**Proposal: marks, not values.** The trigger records `(table, key, column)`
as changed, not the new value. When Mofu sends, it reads the current values
from the app's table. Several edits to one field become one change, and
nothing is stored twice.

### 6.2 Sending

- Changes are sent in batches. Each batch has a number, counted up per
  database. The server remembers the last number it applied for each client
  and applies a batch once, however often it is sent.
- A batch stays marked as in flight until the server answers. The answer says,
  per change, whether it was applied, and carries the values the server now
  holds for those columns. Mofu writes those back, which is how a corrected or
  rejected change returns to the device.
- Marks survive the app being closed. A change is lost only if the database
  is.

### 6.3 Receiving

- The device keeps, per space, how far it has received (a cursor). On
  connecting it sends the cursor and gets everything after it.
- A received value for a column the device has itself changed and not yet had
  answered is skipped: the answer to its own change will carry the settled
  value.
- If the server says the cursor is too old or the client is unknown, the
  device takes the whole space again. Local rows the server no longer has are
  removed unless the device still has an unanswered change for them.

### 6.4 Noticing

Triggers make sure nothing is missed. They do not tell anyone.

- **The screen.** Mofu writes through the app's own connection, so the app's
  library notices as it would any write (`@FetchAll`, a Room `Flow`).
- **Mofu itself.** A commit on the connection wakes the sender.
- **Other processes** (a widget, an app extension, another tab) write through
  their own connection, which Mofu does not hear. Their marks are in the
  table all the same; Mofu sends them when it next looks (on coming to the
  front, on a platform notification). Late, never lost.

### 6.5 Old and new versions of the app

- The app declares a schema number for its synced tables.
- A device does not write columns it does not know, so an old app cannot wipe
  a new column.
- A device that receives a column it does not know drops it. When the app is
  updated and its schema number rises, Mofu takes every space again from the
  start, so the dropped values arrive.
- The server names the oldest schema number it still takes; older apps are
  told to update.

## 7. On the server

Mofu runs inside the app's actors. It does not create actors or databases of
its own.

### 7.1 What the server must be

Mofu needs four things from where it runs:

- one writer per space, so the order of changes is simply the order they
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
- **A binding** (`@mofu-sync/cloudflare`) joins the core to a host: its SQLite,
  its sockets, its way of sleeping.

No more is abstracted than those two things until a second binding is
actually written.

### 7.2 Inside a Durable Object

**Proposal: the shape of the API.** A sketch, to show where the app's code
goes; names are not settled.

```ts
export class GroupSpace extends DurableObject {
  mofu = mofu(this.ctx, {
    schema,                                   // the Drizzle tables
    connect: (identity, db) => memberOf(db, identity) ? "write" : null,
    tables: {
      members:  { write: (identity, change, db) => ownerOnly(db, identity, change) },
      messages: { write: (identity, change) => trimmed(change) },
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

What Mofu does there:

- **Orders.** Each applied change gets the space's next version.
- **Keeps a version per column** of each row, in its own table beside the
  app's, and the keys that were deleted.
- **Applies a batch once**, by the client's batch number, in one transaction
  with the app's tables.
- **Calls the app's checks** on connecting and on every change.
- **Answers** the sender and **passes the change on** to every other socket.
- **Sleeps.** Sockets are hibernating ones; keepalives are answered without
  waking the actor.
- **Shakes hands** on protocol and schema versions, and tells a device to
  start over when it must.

**Proposal: no log.** Sync is by state. To answer "everything after cursor
N" the server selects the columns whose version is greater than N and reads
their current values from the app's tables. Nothing grows with the number of
edits; only the record of deleted keys grows, and it can be cut at a horizon
older than which a device is told to start over.

The app's own code may write to synced tables on the server too (a scheduled
job, a call from another actor). **Open:** whether that goes through a Mofu
function or is caught by triggers as on the device.

## 8. On the wire

One WebSocket per device and space. Mofu's own messages are roughly:

| From | Message | Carries |
| --- | --- | --- |
| device | hello | protocol version, schema number, client id, cursor |
| server | welcome | the space's version, or an instruction to start over or update |
| device | push | a batch number and its changes |
| server | answer | per change: applied or not, and the settled values |
| server | changes | changes by others, and the version they bring the device to |

**Proposal.** These messages are protobuf, generated for each language with
`buf`. That is the only schema language in the project and the app never sees
it.

The protocol is written down as a document with test vectors that every
implementation runs. No implementation is the reference. A client depends on
nothing but "run SQL" and "run a transaction", so one for another SQLite
library or another language can be added by anyone.

## 9. Packages

| Where | Name | What |
| --- | --- | --- |
| npm | `@mofu-sync/server` | the server's core, apart from any host |
| npm | `@mofu-sync/cloudflare` | the core joined to Durable Objects |
| npm | `@mofu-sync/check` | the check of section 3.2 |
| crates.io | `mofu-sync` | the Rust client's core, apart from any SQLite library |
| crates.io | `mofu-rusqlite` | the core joined to rusqlite |
| Swift | `mofu-sync/mofu-sqlitedata` | the Swift client |
| Maven | `dev.mofusync:mofu-room` | the Android client |

This repository holds the protocol, its vectors, the server, the Rust crates
and the Android library, so a change to the protocol changes all of them at
once. The Swift package lives in its own repository because a Swift package
is its repository's root.

## 10. Order of work

1. The protocol document and its vectors.
2. `@mofu-sync/server`, `@mofu-sync/cloudflare` and `mofu-rusqlite`, with one
   identity per space. First
   used by Deadlock字幕 (Rust only, small data, sync not yet released).
3. `mofu-sqlitedata` and `mofu-room`, several identities per space. Pochical moves
   over last: it has users, and its clock-based ordering is replaced by the
   rule of section 5 when it does.
4. A thin browser client (connects, keeps rows in memory, writes straight
   through; not local-first) when Pochical gets a web version.

Clients for other SQLite libraries (Expo, wa-sqlite) and bindings for other
hosts (`@mofu-sync/rivet`) wait until someone needs one.

## 11. Open

- Read rules finer than a whole space (section 4).
- The delete rule (section 5), and how long deleted keys are remembered.
- Marks instead of values on the device (section 6.1).
- State instead of a log on the server (section 7).
- Server-side writes to synced tables (section 7).
- Protobuf for Mofu's own messages (section 8).
- Whether the Swift client sits on GRDB, so it serves both GRDB and
  SQLiteData.
- Files (pictures and other large values): R2 beside the space, or left to
  the app.
- What happens when a device that already has data connects to a space that
  already has data (signing in on a second device): a rule of Mofu's, or the
  app's choice.
- The license.
