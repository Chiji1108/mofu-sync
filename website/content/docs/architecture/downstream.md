---
title: Downstream
---

What can be built on a sync actor's change log, outside the actor: a copy
to start over from, a stream of changes, tables to query across actors,
and a history. This page is a design. None of it is in
[the protocol](/docs/spec) yet, and none of it is needed for sync.

## The core stands alone

Everything Mofu promises ([What always holds](/docs/architecture/invariants))
holds with a Durable Object and nothing else. The reason is not taste. A
write to R2, to a stream or to D1 cannot be part of the actor's
transaction, so nothing a device relies on may depend on one having
happened.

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
| Core | `@mofu-sync/server`, `@mofu-sync/durable-objects` | the actor | Sync | always |
| Copies | `@mofu-sync/r2` | the actor | A device starts over without the actor sending every row | yes |
| Stream | `@mofu-sync/k2` | the actor | The actors' changes, for anything outside them to follow | when something reads it |
| Projections | `@mofu-sync/d1` | a reader of the stream | Tables to query across sync actors | the app's choice |
| History | `@mofu-sync/basin` | a reader of the stream | Every change kept, to be asked about later | the app's choice |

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

Two of these are given to the actor, and two are not. Copies and the
stream are things the actor does with its own log, so the app names them
where it sets the actor up. A projection and a history read the stream
from a Worker of their own, and the actor does not know of them.

```ts
// In the actor (a sketch; the names are not settled)
mofu = mofu(this.ctx, {
  schema,
  tables: { /* ... */ },
  use: [
    r2({ bucket: env.COPIES }),
    k2({ stream: env.CHANGES }),
  ],
});

// In a Worker of its own, on a timer
export default reader({
  stream: env.CHANGES,
  into: [d1({ database: env.READ }), basin({ pipeline: env.HISTORY })],
});
```

What can be given in `use` is a short, closed list: where to hand
entries, where to write copies, and who the caller is
(`@mofu-sync/better-auth`). It is not a way to change how a batch is
applied.

## Handing entries on

The change log is the actor's outbox.

- **The actor keeps one more number: *handed through***, the version up
  to which its entries have been handed on.
- **An alarm hands on what is after it**, many entries in one call, and
  moves the number when the call succeeds. Nothing is handed on inside
  the transaction that applies a batch, so a device never waits for it.
- **An entry may be handed on twice** (a call whose outcome is not known
  is made again). It carries the actor's id, the version before it and
  the version after it, so whoever reads it applies it once and in order:
  an entry whose `after` is where the reader stands is applied; one at or
  before is dropped; one further on means something is missing.
- **Trimming does not wait.** If the stream cannot be reached for longer
  than the log is kept, entries are trimmed unsent, and the next entry
  handed on says so by its `after`. The reader then takes that actor
  whole, as a device behind the log does
  ([Starting over when it must](/docs/architecture/actor-to-actor)). So
  the actor's size stays bounded whatever happens downstream.
- **An entry carries everything**, rows kept from an identity among them,
  with whom each is kept from. Whatever reads the stream is the app's own
  server code, and is trusted as the actor is.

One stream carries many actors. Each record names its actor, and order is
kept for each actor by the versions, not by the stream.

## A reader is a device that holds everything

Whatever follows the stream (a projection, the history) does what a device
does with the line it receives: it keeps, for each actor, the version it
has reached, and applies entries by the one rule
([Confirmed and pending](/docs/architecture/confirmed-and-pending)). It
has no log of its own, so it is the simple half of a device.

- **A new reader starts from the actors, not from the stream.** The
  stream keeps records for a time and no longer. A reader that is new, or
  was away past that, asks each actor for the whole and then follows.
  That is `since`, as one actor asks another
  ([Sync actor to sync actor](/docs/architecture/actor-to-actor)).
- **A projection is the app's tables again, in one database**, each row
  with the actor it came from. It is read, never written: a write goes to
  the actor. It trails the actors by a little, and rows of different
  actors are not of one moment.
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
  last, and is of use while the change log still reaches back to it.
- **It is fetched through the app's Worker**, which has already decided
  who may connect.
- Tables that are paged or divided are not in it. A device asks for those
  ([Where a row belongs](/docs/architecture/placement)).

## History

Mofu keeps no history, and that does not change
([Cost](/docs/architecture/cost)). An app that wants one reads the stream
into tables that are only added to, where every entry stays.

- **It grows with the edits, for good.** That is the one thing the core
  refuses to do, so it is a layer the app chooses and pays for.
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
| K2 | Delivered at least once; nothing is deduplicated; order across readers that share a subscription is not kept | Entries carry their actor and versions, and the reader puts them right |
| K2 | A record is 1 MB at most, a call 5 MB; a stream takes 30 MB a second | An entry of the change log must fit a record |
| K2 | Read by asking (a lease, then an acknowledgement); each subscription reads the whole stream | A reader is a Worker on a timer, or an actor with an alarm |
| Basin | Takes events over HTTP or a Worker's binding, and writes Iceberg tables in R2; K2 is not named as a source | The history is fed by a reader of the stream, or by the actor directly where nothing else reads |
| Basin | Whether rows can be deleted is not said on the pages read | Open |

## Not yet known

- What the stream costs for a busy actor, once K2 is billed.
- Whether an entry should be cut where it is larger than a record.
- Whether the shape of an entry on the stream is a contract with a
  version of its own, apart from the protocol's.
- How a projection learns of an actor it has never heard from, and of one
  that was deleted.
- Whether Workflows have a place: for work that spans many actors and
  must finish (removing one person from every actor, building a
  projection anew). Trimming and forgetting stay with the actor's alarm.
