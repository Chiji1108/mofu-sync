---
title: "7. On the server"
---

Mofu runs inside the app's actors. It does not create actors or databases of
its own.

## 7.1 What the server must be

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

## 7.2 Inside a Durable Object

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

## 7.3 What Mofu does there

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
number of edits; the record of deleted keys is cut back as section [5](/docs/design/05-when-two-changes-meet) says.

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
code in a sync actor, both needed for section [7.6](/docs/design/07-on-the-server#76-from-one-sync-actor-to-another):

- after a batch has committed, Mofu calls a function of the app's with what
  changed;
- the app can ask Mofu for everything changed after a version, in tables it
  names. It is the reading a device catches up from, so it costs nothing
  kept.

## 7.4 When the tables change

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

## 7.5 What it costs to run

Mofu is built to be cheap to run before it is built to be fast to sync. The
person at the screen is served by the device's own SQLite, so whether a
change reaches the server in 50 ms or in half a second is not felt. What the
server writes and keeps is paid for by whoever runs the app, every month,
for every user. So where the two pull apart, Mofu gives up speed of sync
for fewer rows written, less kept, and less time awake.

What that decides:

- **Few rows written for each change.** One packed record of Mofu's beside
  the app's row (section [7.3](/docs/design/07-on-the-server#73-what-mofu-does-there)), not one per column.
- **Changes sent together.** A device gathers what the app wrote over a
  short moment into one batch, so many edits wake the sync actor once and
  write one record of the batch. How long it gathers is the app's to set; a
  chat wants it short.
- **Asleep whenever nothing is said.** Sockets hibernate, and keepalives
  are answered without waking the sync actor.
- **Nothing kept that grows with edits.** State, not a log; deletes and
  kept answers are forgotten after the period (section [5](/docs/design/05-when-two-changes-meet)).
- **Not everything sent to everyone.** A paged table sends a page, not the
  table (section [3.6](/docs/design/03-tables#36-tables-too-large-to-hold-whole)).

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

## 7.6 From one sync actor to another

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
(section [5](/docs/design/05-when-two-changes-meet)) is answered with everything, as a device would be.

Mofu does not copy tables between sync actors by itself. A copy that is
"these rows, for as long as that is shared" is a condition, and conditions
are the app's (section [3.6](/docs/design/03-tables#36-tables-too-large-to-hold-whole)).

Where the device can do it, it may be simpler there. A device is connected
to the person's sync actor and the group's alike, so the app can write the
person's row and the group's copy in one local transaction, and Mofu syncs
each to its own sync actor. That works offline and needs no call between
actors. It does not cover changes made on the server, nor a device running
an older app.
