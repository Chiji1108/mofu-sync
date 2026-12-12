---
title: Where a row belongs
description: A row's place is fixed when it is made. Partitions, rows that go with a row, and rows kept from someone all follow from that.
---

Three things an app wants look alike once they are set side by side:

- a device holds some of a table and not the rest (the events of two
  calendars out of forty);
- some rows go with another row (the reactions to a line) and should be
  held wherever that row is held;
- a row must not reach someone (a line from a person they had blocked).

Each asks "which rows go to whom". Asked of rows as they change, that is
the question Mofu refuses: the server would have to work out, with every
change, which rows came into view and which left it
([Partial sync](/docs/architecture/partial-sync)). Asked once, when the
row is made, it costs nothing afterwards. So there is one rule:

**Where a row belongs is fixed when the row is made, and never changes.**

This page gives the reasons. The rules are in [the protocol](/docs/spec):
[Terms](/docs/spec/terms) for a row's place,
[Taking up a partition](/docs/spec/receiving#taking-up-a-partition) and
[Rows kept from an identity](/docs/spec/receiving#rows-kept-from-an-identity).

## A row's place

Every synced row has a place, of three parts:

| Part | Where it comes from | What it decides |
| --- | --- | --- |
| Partition | a column of the row that is never changed, named by the app. A table with none is one partition | which devices hold the row: those that hold its partition |
| Arrival | the sync actor's version when it inserted the row | which page the row is in, for a device that holds its partition in part |
| Kept from | the app's check, when the row is inserted. Usually no one | which identities the sync actor never sends the row to |

A fourth declaration gives a row no place of its own: **it goes with
another row**, named by columns that are never changed, and has that row's
place.

The parts are used by different sides, and that is the whole division of
work:

- **The device chooses what it holds**, by partition and by range. It is a
  matter of room and of what the person is looking at. The sync actor
  need not know what a device holds.
- **The sync actor decides what is kept from whom.** It is a matter of what
  may be seen, so it cannot be left to a device
  ([Access control](/docs/architecture/access)).

## What follows for every part

- **A column that places a row is never changed.** A partition column, and
  the columns that name the row another goes with. An update to one is
  rejected, and the device is given the value back. A column of the key
  is such a column already.
- **Moving a row is a delete and an insert** under a new key, as it is
  between sync actors ([Tables](/docs/architecture/tables#what-a-synced-table-must-hold-to)).
- **Both sides declare the same**, and the check compares them
  ([Telling Mofu, and the check](/docs/architecture/tables#telling-mofu-and-the-check)): which column
  is a table's partition, and which row a table's rows go with. Whom a row
  is kept from lives on the server only, as a column's rule does.
- **An insert that meets an existing row** (two devices made the same key)
  is taken as an update, so it must name the same partition and the same
  row to go with, or it is rejected.

## Partitions

The app names one column of a table as its partition: an event's calendar,
a line's channel. Its rows with one value there are one partition.

- **A device holds the partitions the app asks for**, and lets them go
  again. Which there are is the app's to know, usually from a full table
  that lists them (the calendars, the channels).
- **Whole or in pages is a separate choice.** A range is always a range of
  one partition. A full table is one partition held from the start; a
  paged table is one partition held in part; a table can be divided and
  paged at once, and nothing new is needed for it.
- **Taking a partition up is asking for a page of it**: its newest page,
  and for a full table the older ones after it until none is left. It is answered in its place among the sync actor's other
  messages, as a page is, so what comes after it is newer.
- **Changes are sent to every device, and a device passes over what it does
  not hold.** An insert carries the row, so the device reads its partition
  from it. That keeps the sync actor from having to remember what each
  socket holds, which a sleeping actor would have to write down.
- **Starting over, the sync actor sends nothing of a table that is
  divided or paged.** It does not know which partitions a device held. The device does: it keeps
  the list through a restart and asks for each again once it has caught
  up.
- **It is not a read rule.** An identity that may connect may ask for any
  partition.

## Rows that go with a row

A table names the row each of its rows goes with: a reaction names its
line, by the columns that hold the line's key.

- **Such a row is held where its row is held.** A device keeps a row that
  arrives if it has the row it goes with, and passes over it if not. It
  keeps nothing more to know this.
- **It is sent with its row.** A page of lines carries the reactions to
  them. A device that lets a range go lets go of the rows that went with
  its rows.
- **It ends with its row.** Deleting a row deletes the rows that go with
  it, on the sync actor and on every device, without a delete being sent
  for each. An insert that names a row the sync actor does not have is
  answered *gone*, so no deleted key need be remembered for it.
- **A row may go with a row that goes with another.** Its place is found
  by following them.
- **A row whose parent a device does not have is not held**, and is not
  fetched for its own sake. A change the device made to it is still sent:
  a change needs no row on the device.
- **It is kept from whomever its row is kept from**, and from whomever its
  own check adds.

This is what a foreign key with "on delete cascade" says, and the app
declares it as its library does. Mofu does not ask SQLite to enforce it:
rows still arrive one at a time
([What a synced table must hold to](/docs/architecture/tables#what-a-synced-table-must-hold-to)).

## Rows kept from someone

When a row is inserted, the app's check may say whom it is kept from: the
identities that are never sent it.

- **It is said once, by the server, and stored by Mofu** beside the row's
  versions. It is not a column of the app's table: a column would travel
  to the row's writer and tell them.
- **Nothing later changes it.** Unblocking someone does not deliver what
  was kept while they were blocked. That is what "fixed when it is made"
  means here, and it is what makes it cheap.
- **Everything the sync actor sends goes through one filter**: changes as
  they happen, the change log sent again, the whole on starting over,
  pages, and rows asked for by key (which are answered *gone*). There is
  one place in the core where a row is handed to a socket, and the filter
  is there. A row kept from someone that slips past is a leak, so each of
  those paths has a vector.
- **A message may arrive empty.** A device still hears that the version
  moved, so it never takes a kept row for a message it missed.
- **The writer is told nothing.** Their row was applied, and they are
  told so. Their other devices receive it.
- **To the identity it is kept from, the row is not there.** A change to
  its key from that identity is answered as a change to a missing row.
- **It costs only where it is used.** An entry of the change log is sent
  as it was stored unless one of its rows is kept from someone; only then
  is it made again for that identity.
- **A database is one identity's at a time.** It says on connecting whose
  rows it holds, and one that connects as someone else takes the sync
  actor whole again: what it held was sent to another reader.
- **It is for the exception.** Readers who should see different rows as a
  rule belong in different sync actors. Kept rows are a few among many.

## A chat, as an example

> **Proposed API.** This code shows how it is meant to read. It is taken
> from [the example app](/docs/architecture/example), and may change before
> the first release ([Packages](/docs/architecture/packages#the-proposed-api)).

```ts title="server/workspace.ts"
messages: {
  partitionBy: 'channelId',
  sync: paged({ pageSize: 50 }),
  write: (identity, change, db) => {
    if (change.kind !== 'insert') return
    if (change.values.author !== identity) return reject('a message is written under your own name')
    return {
      values: { body: change.values.body.slice(0, 4000) },
      keptFrom: blockedBy(db, identity),
    }
  },
},
// ...
reactions: {
  goesWith: { table: 'messages', by: ['messageId'] },
},
```

A device holds `channels` and `tasks` whole, the messages of the channels
it has open by the newest page, and the reactions to the messages it has.
A message from someone a member had blocked never reaches that member,
nor do the reactions to it.

## What is not settled

- What it costs the sync actor to find a partition's rows in the order
  they arrived. An index of Mofu's own would be one more row written for
  each insert into a table that is divided and paged
  ([Cost](/docs/architecture/cost)).
- What it costs to catch up a device that was away for long. It is sent
  every change the log holds since, for partitions it does not hold too,
  or it starts over. The sync actor does not skip ahead to the newest
  page of a busy partition: that took a rule of its own, and was left out.
- The largest page, now that a page carries the rows that go with its
  rows ([the protocol's list](/docs/spec/open)).
- Whether deleting a row should be able to leave the rows that go with it
  (a line taken back whose reactions are kept). This page says no.
