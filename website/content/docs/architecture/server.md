---
title: On the server
---

Mofu runs inside the app's actors. It does not create actors or databases of
its own.

## Three parts, and what each answers for

| Part | Runs in | Answers for | Is needed |
| --- | --- | --- | --- |
| **Data plane** | the sync actor: a Durable Object and its SQLite | The rows and their versions, the order of changes, conflicts, the app's checks, the change log, the sockets. Every promise of sync | always |
| **[Control plane](/docs/architecture/control-plane)** | the app's Worker, and one small database (D1) | Which actors there are, which life of each this is (its epoch), and whether it has ended | always. It is written only when an actor is first reached, put back from a copy, or ended |
| **[Downstream](/docs/architecture/downstream)** | outside both: R2, K2, D1, Basin | Copies to start over from, a stream of changes, tables to query across actors, a history | as the app chooses |

The lines between them:

- **The data plane decides everything about a change, alone, in one
  transaction.** Who may connect and what they may write are checked
  there too, by the app's functions, against the rows as they are
  ([Access](/docs/architecture/access)). So are the versions of the
  protocol and of the app's schema. None of that is the control plane's.
- **The control plane holds only what an actor cannot know about
  itself**: that it was put back, that it was ended, that it exists at
  all. It is read when a device connects and written a few times in an
  actor's life. It never sees a row.
- **Downstream is told, after the fact.** The data plane hands its change
  log on when it has committed, and does not wait. Nothing downstream is
  asked before a change is applied, and nothing a device relies on
  depends on it.
- **Each part knows the one before it and not the one after.** The
  control plane does not know what is downstream; the data plane does
  not know who reads what it hands on.

## What the server must be

Mofu needs four things from where it runs:

- one writer per sync actor, so the order of changes is simply the order they
  were applied;
- a SQLite database that belongs to that writer;
- writes that commit together;
- WebSockets that stay open while the writer sleeps.

Cloudflare Durable Objects give all four, and Mofu is designed for them.
The server uses what they give without holding back for another host:
hibernating WebSockets, alarms for trimming the change log and forgetting
deleted keys, their storage and its limits.

Another host is not ruled out. One that can give the same may get a
binding of its own. Rivet Actors appear to give the four; nothing has been
built or tried there, and no decision of Mofu's waits on whether they can.
[The protocol](/docs/spec) names no host.

The server is therefore in two parts, as the clients are:

- **The core** (`@mofu-sync/server`) orders, keeps versions, applies a batch
  once and calls the app's checks. It depends on two things only: "run SQL in
  a transaction" and "send to a socket". It imports nothing from a host, so
  the protocol's vectors run against it in Node.
- **A binding** (`@mofu-sync/durable-objects`) joins the core to a host: its
  SQLite, its sockets, its way of sleeping.

No more is abstracted than those two things until a second binding is
actually written.

## Inside a Durable Object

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

## What Mofu does there

- **Orders.** Each applied change gets the sync actor's next version.
- **Keeps a version per column** of each row, in its own table beside the
  app's, the keys that were deleted, and the changes of a recent period.
- **Applies a batch once**, by the client's batch number. Ordering, the
  app's checks, the app's tables, the versions and the record of the batch
  are one transaction.
- **Answers** the sender and **passes the change on** to every other socket,
  after the transaction has committed.
- **Sleeps.** Sockets are hibernating ones; keepalives are answered without
  waking the actor.
- **Shakes hands** on protocol and schema versions, and tells a device to
  start over when it must.

**State, and a short log beside it.** The sync actor holds the latest
state and judges every change against it. For each transaction it also
keeps, for a period, the message it sent to the connected devices. To
answer "everything after cursor N" it sends those messages again; a device
that was away for longer than they are kept is sent the state whole. So
what a reconnect reads grows with what changed, not with the tables, and
nothing is kept for good that grows with the number of edits
([Trimming the change log](/docs/spec/actor-state#trimming-the-change-log)).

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
code in a sync actor, both needed for [From one sync actor to another](/docs/architecture/actor-to-actor):

- after a batch has committed, Mofu calls a function of the app's with what
  changed;
- the app can ask Mofu for everything changed after a version, in tables it
  names. It is the reading a device catches up from, so it costs nothing
  more to keep.

## When the tables change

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
