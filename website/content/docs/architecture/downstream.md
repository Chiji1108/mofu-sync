---
title: Downstream
---

What can be built on a sync actor's change log, outside the actor: a copy
to start over from, a stream of changes, tables to query across actors,
and a history. This page is a design. None of it is in
[the protocol](/docs/spec) yet, and none of it is needed for sync.

## Told after the fact

Sync is the actors and [the control plane](/docs/architecture/control-plane),
and both are always there
([Three parts](/docs/architecture/server#three-parts-and-what-each-answers-for)).
What is on this page comes after them. A write to R2 or to a stream
cannot be part of the actor's transaction, so the actor commits first and
tells what is downstream afterwards, and nothing a device relies on
waits for that.

So the truth stays where it is: the app's tables in the actor, and the
versions beside them. The change log is not the truth. It is what the
actor already keeps to catch devices up, and each of its entries is
already what an event would be: one transaction, with its place in the
actor's order.

What was weighed and left is making the log the truth (event sourcing in
full: the tables rebuilt from the events). It would mean an app's own
write on the server is no longer a write to a table; that a row cannot be
removed for good without rewriting a log that is only added to; and that
every old entry must be read by every later schema.

## The layers

| Layer | Package | Where it runs | What it is for | In the recommended deployment |
| --- | --- | --- | --- | --- |
| Sync | `@mofu-sync/server`, `@mofu-sync/durable-objects`, `@mofu-sync/d1` | the actor, and the control plane | Sync | always |
| Copies | `@mofu-sync/r2` | the actor | A device starts over without the actor sending every row | yes |
| Stream | `@mofu-sync/k2` | the actor | The actors' changes, for anything outside them to follow | when something reads it |
| Projections | `@mofu-sync/d1` | a reader of the stream | Tables to query across sync actors | the app's choice |
| History | `@mofu-sync/basin` | a reader of the stream, or the actor | Every change kept, to be asked about later | the app's choice |

A package is named for what it sits inside, as the others are
([Packages](/docs/architecture/packages)). A projection in another
database is another package beside `@mofu-sync/d1`.

Each layer knows the ones above it in this table and none below. The core
knows of no layer: it is told, when the app sets it up, where to hand its
entries.

Copies are recommended because they take cost away: a restart is read
from R2 and not sent by a woken actor. The stream is not on by default,
because a stream nobody reads is paid for on every change and gives
nothing.

Copies and the stream are things the actor does with its own log, so the
app names them where it sets the actor up. A projection reads the stream
from a Worker of its own, and the actor does not know of it.

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

```ts title="server/workspace.ts"
use: [r2({ bucket: this.env.COPIES }), k2({ stream: this.env.CHANGES })],
```

```ts title="server/reader.ts"
export default reader<Env>((env) => ({
  stream: env.CHANGES,
  control: d1(env.CONTROL),
  into: [
    // Tasks and messages of every workspace in one database, to search across them.
    projection({ database: env.SEARCH, schema, tables: ['tasks', 'messages'] }),
    // Every change, to ask about later. It may have gaps, and they are recorded.
    basin({ pipeline: env.HISTORY }),
  ],
}))
```

A history is given to the reader beside the projection where it may have gaps, and
to the actor in `use` where it must be whole ([History](#history)).

What can be given in `use` is a short, closed list: where to hand
entries, where to write copies, and who the caller is
(`@mofu-sync/better-auth`). It is not a way to change how a batch is
applied.

## Handing entries on

The change log is the actor's outbox.

- **For each place it hands entries to, the actor keeps a number:
  *handed through***, the version up to which that place has them. Two
  places are two numbers, so one that fails does not hold back or hide
  the other.
- **An alarm hands on what is after it**, many records in one call, and
  moves the number when the call succeeds. Nothing is handed on inside
  the transaction that applies a batch, so a device never waits for it.
- **A record may be handed on twice** (a call whose outcome is not known
  is made again), and records of one actor may arrive out of order.

Every record carries the number of the stream's format, the actor's id
and epoch ([The control plane](/docs/architecture/control-plane)), the
version **before** it and the version after it. The format's number
is the stream's own and moves apart from the protocol's: a reader that
meets a number it does not know stops, and does not guess.

There are four kinds of record:

| Record | Says |
| --- | --- |
| **entry** | one entry of the change log: the row changes of one transaction, rows kept from an identity among them, with whom each is kept from |
| **skipped** | the entries from `before` to the version were trimmed before they could be handed on |
| **born** | this actor exists: the name the app reaches it by, and its id |
| **ended** | this actor was deleted |

Whatever reads the stream is the app's own server code, and is trusted as
the actor is.

**A reader applies a record when its `before` is the version the reader
has reached for that actor**, and then stands at the record's version. A
record whose version is at or below where the reader stands is dropped.
One whose `before` is further on is held until what is missing arrives.

One stream carries many actors. Order is kept for each actor by these
versions, not by the stream.

### When the place cannot be reached

The actor's log is trimmed by age and by room
([Trimming the change log](/docs/spec/actor-state#trimming-the-change-log)).
What happens to entries not yet handed on is chosen for each place:

- **May skip** (the default). Trimming does not wait. The alarm that
  trims hands on a *skipped* record for what it removed, so the gap is
  said by the actor itself and not left to be inferred from the next
  entry, which for a quiet actor might never come. The actor's size stays
  bounded whatever happens downstream.
- **Must not skip.** Trimming waits for this place. Nothing is lost, and
  the actor's log grows for as long as the place cannot be reached; the
  app is told when it passes a size the app sets. A Durable Object holds
  10 GB, so this is a choice to make knowingly.

### Actors that appear and end

- **An actor hands on *born* before its first entry**, and again under a
  new id and a greater epoch if it is put back from a copy. A reader that
  meets a greater epoch for a name it knows drops what it held and takes
  the actor whole; a record of a lesser epoch than the reader has is
  dropped.
- **An actor that the app deletes through Mofu hands on *ended*** first.
- **A reader keeps, for each actor it has heard from, the epoch and the
  version reached.**
- **A reader that is new reads the registry** of
  [the control plane](/docs/architecture/control-plane#the-registry).
  Records that are older than the stream keeps cannot tell a new reader
  of an actor that has been quiet.

## Two kinds of reader

Whatever follows the stream does what a device does with the line it
receives: it keeps, for each actor, the version it has reached, and
applies entries by the one rule
([Confirmed and pending](/docs/architecture/confirmed-and-pending)). It
has no log of its own, so it is the simple half of a device.

A projection and a history look alike and promise different things.

| | Projection | History |
| --- | --- | --- |
| What it must hold | the latest state | every change |
| A record missed | can be made good | cannot |
| Made good how | the actor is taken whole | it is not; the gap stays |
| Handed on twice | applied once, by the versions | stored twice, told apart by the versions when read |

### A projection

- **It is the app's tables again, in one database**, each row with the
  actor it came from. It is read, never written: a write goes to the
  actor. It trails the actors by a little, and rows of different actors
  are not of one moment.
- **Whatever it misses, it takes the actor whole**: on a *skipped*
  record, on first hearing of an actor, and when it has itself been away
  for longer than the stream keeps records, which it knows from its own
  clock. That is `since`, as one actor asks another
  ([Sync actor to sync actor](/docs/architecture/actor-to-actor)).
- **A new projection starts from the actors, not from the stream.**
- **This is where questions across actors are answered**: a search over
  every channel, a count for an admin page. Until now that was the app's
  to build from nothing ([Partial sync](/docs/architecture/partial-sync)).

## Copies

A copy is the rows of an actor's tables held whole, as they were at some
version, written to R2. Welcome names it; the device takes it, then the
change log from that version on
([Reserved for later](/docs/spec/reserved)).

- **It holds only rows kept from no one.** The actor sends the rest
  itself, to those who may have them.
- **It is made by the actor's alarm**, when enough has changed since the
  last, and is of use while the change log still reaches back to it. The
  object is written first and noted in the actor after, so the actor
  never names a copy that is not there.
- **It is fetched through the app's Worker**, which has already decided
  who may connect.
- Tables that are paged or divided are not in it. A device asks for those
  ([Where a row belongs](/docs/architecture/placement)).

## History

Mofu keeps no history, and that does not change
([Cost](/docs/architecture/cost)). An app that wants one keeps every
record in tables that are only added to.

- **It grows with the edits, for good.** That is the one thing the core
  refuses to do, so it is a layer the app chooses and pays for.
- **What was never handed on cannot be had again.** The actor holds the
  latest state, not the changes that led to it. So a history is one of
  two things, and the app says which:
  - **A history that may have gaps.** Fed from the stream, or by the
    actor where it may skip. Each gap is in the history as a *skipped*
    record, so what is missing is known. This is not an audit log, and
    must not be called one.
  - **A whole history.** The actor hands its entries to the history
    itself, as a place that must not be skipped. It does not go by way of
    the stream, which forgets after a time and from which a reader that
    falls behind loses records.
- **Even a whole history starts when it is turned on.** What an actor did
  before is not in it, beyond the state it then had.
- **Removing someone's data** from a history is the app's to plan before
  it turns one on. Whether rows can be removed from the tables Basin
  keeps is not yet known to us.
- **It is not for catching up.** A device behind the log takes the actor
  whole.

## What Cloudflare gives, as read in December 2026

Read from Cloudflare's pages, not tried.

| | What the pages say | What follows |
| --- | --- | --- |
| K2 | Public beta; billing not yet on; 10 GB an account during the beta | Not to be relied on by the core |
| K2 | 20 streams an account | One stream for an app, not one for an actor |
| K2 | Records are kept 7 days by default, 30 at most | It is a stream, not a history; a new reader starts from the actors |
| K2 | Delivered at least once; nothing is deduplicated; order across readers that share a subscription is not kept | Records carry their actor and versions, and the reader puts them right |
| K2 | A record is 1 MB at most, a call 5 MB; a stream takes 30 MB a second | An entry of the change log must fit a record |
| K2 | Read by asking (a lease, then an acknowledgement); each subscription reads the whole stream | A reader is a Worker on a timer, or an actor with an alarm |
| Basin | Takes events over HTTP or a Worker's binding, and writes Iceberg tables in R2; K2 is not named as a source | A history is fed by a reader of the stream, or by the actor itself |
| Basin | Whether rows can be deleted is not said on the pages read | Open |

## Not yet known

- What the stream costs for a busy actor, once K2 is billed.
- Whether an entry should be cut where it is larger than a record.
- How long a reader holds a record that came ahead of its turn before it
  takes the actor whole.
- Whether Workflows have a place: for work that spans many actors and
  must finish (removing one person from every actor, building a
  projection anew). Trimming and forgetting stay with the actor's alarm.
