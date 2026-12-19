# @mofu-sync/derived

A trial. Rows worked out from other rows of a sync actor, kept as rows of a synced table that only the server writes: how many of
each reaction a message has, the last message of a channel, how many messages someone has not read. A device is sent them as any rows,
so no client and nothing of the protocol knows of it. It is written with what an app's server is given: the changes, the server's own
writes and Drizzle's queries. An actor is given it as one of its `writers`: it is told of each change before `onChange`, and the actor
does not start unless `write` says `'server'` of every table it keeps.

```ts
const kept = derived(workspace, (d) => [
  d.aggregate({ from: reactions, into: reactionCounts, groupBy: { messageId: reactions.messageId, emoji: reactions.emoji }, values: { count: count() } }),
  d.aggregate({ from: messages, into: latest, groupBy: { channel: messages.channel },
    first: { orderBy: [desc(arrival(messages))], columns: { body: messages.body, author: messages.author } } }),
  d.materialize({ into: talks, touched: { /* each table read */ }, row: (key, db) => /* any query */, visibility: ({ userId }) => ({ visibleTo: [userId] }), all: (db) => /* every key */ }),
])

mofu(this.ctx, { definition: workspace, write: { reactionCounts: 'server', latest: 'server', talks: 'server' }, writers: [kept] })
```

## Three ways

| | For | Said |
| --- | --- | --- |
| `aggregate` | one table, grouped by some of its columns | `groupBy`, and `values` with Drizzle's `count()`, `sum()`, `where`; `first` with `asc` and `desc` |
| `materialize` | any query: several tables, one row for each member | `row`, the keys each table `touched`, `all`, `visibility` |
| `onChange` | anything else | the app's own writes |

A change names the keys it touched, and each is worked out again whole. So an edit, a delete and a row that moves to another group are
one case, and nothing is added to or taken from what is held, unless `added` of `materialize` says how for a row that was added.

## Whom the rows are sent to

- **`aggregate` counts only rows that everyone is sent**, so that nobody learns of one they are not sent. `hidden: 'counted'` says
  otherwise.
- **Where the table read has a parent, the table kept has the same one**, and this is refused otherwise: rows deleted with their
  parent are deleted without a word to `onChange`. The rows kept are then sent with the parent and deleted with it.
- **`materialize` says `visibility`**, `'everyone'` or of each key. For what is one person's, a row for each: `visibleTo: [userId]`.
- **Whom a row is sent to is said where it is made.** A rule that says otherwise later leaves the rows made before as they were:
  `check()` reports them, with `sentTo`, and `rebuild()` deletes each and makes it again. Of a table that has a parent, this is not looked at.

## What it costs

Each key touched is one query over its group, so the rows read are as many as the group has, and the rows written are those that differ.

| | Rows read at a change |
| --- | --- |
| `values` | every row of the group |
| `first`, with no index | every row of the group |
| `first`, with an index on the columns of `groupBy`, then of `orderBy`, then the key | 1 to 10 |

For `first: { orderBy: [laps.ms] }` grouped by `laps.track`, of a table whose key is `id`:

```sql
create index laps_track_ms on laps (track, ms, id)
```

The columns are in the order and direction of `orderBy`, and the key is last because it decides between rows that are alike.
With `first` alone and no `values`, nothing else is read.

## All of it again

`rebuild(mofu)` works every row out again and writes those that differ: after a rule changed, or where one is added to an actor that
has rows. For `aggregate` it is one grouped query; for `materialize`, the query of each key. `check(mofu)` says what differs and writes
nothing: at the end of a test, it finds a table left out of `touched`.

## What is promised

Three things, and they are not promised alike.

| | What it says | Whether it holds |
| --- | --- | --- |
| **Each row is right** | A row that is held is the row its rule works out, of the rows as they were at the last change `onChange` was told of | Always |
| **All the rows are there** | Every key that would have a row has one | Not where a row could not be written: it is missing, and told |
| **It comes right by itself** | With nothing done, what is held becomes right and whole again | Depends on why it was not, as below |

Each row is right of the rows its rule reads, where `touched` names every key a row is counted in, and `added` says what `row` would.

### A row that cannot be written

A row that is worked out may be one the actor does not write, for the rows as they are: it has a parent, and with the parent's other
rows it would be more than is sent with one row; it is itself too large for a row; or its parent is not there. The row it was worked out
of had room, and stands.

- **It is passed over, and told**: `derived(definition, rules, { notWritten })` is given the table, the key and the reason. Left out, it is logged.
  Nothing is thrown for it, so every change after it is told, of that row and of any other.
- **What was held of it is deleted.** A count is never the count of before, and a row is never half of one and half of another. Of the
  first rows of a group, those that could be written are held, so there may be fewer.
- **What reads it has no row of it either.** A rule that reads a table that is kept is right of the rows of that table, and no more: where a row
  is missing there, what is worked out of it is worked out without it, and nothing tells of that but the `notWritten` of the row that is missing.
  So is a copy: the actor it is kept in is sent the rows there are. A rule that reads the rows themselves, and not what is kept of them, has no such gap.
- **It is worked out again at the next change that touches it**, and written if it has room by then: a row it is worked out of that is deleted makes
  room and touches it at once. Room made by other rows touches nothing, and `rebuild()` writes it then. Nothing writes it by itself.
- **What a table with a parent keeps takes room from that parent**: the last two notes of a message, kept beside the notes, are their bytes twice.

### A mistake in a rule

A write the actor would not make whatever the rows hold, as a number where a column holds text, is thrown, and so is what a query of a
rule throws. `onChange` is then not told of that change nor of any after it, the changes wait in the event log, and what is held is as it was
at the last change it was told of. Once the rule is mended they are told in order, each `late`, and what is held comes right by itself.

### Why it is not right, and what mends it

| Why | By itself | Otherwise |
| --- | --- | --- |
| A rule threw, or wrote what no rows would have written | yes, once the rule is mended | |
| A row had no room, or was too large | at the next change that touches its key | `rebuild()` |
| A rule was changed: what it works out, `limit`, whom its rows are sent to | no | `rebuild()` |
| `touched` leaves out a key | no | `check()` in a test finds it; then the rule is mended, and `rebuild()` |

A row that is kept is deleted where its group has no rows, and where it cannot be written. So no table of the app's own has a table that is
kept as its parent: that is refused where the rules are said.

## Late changes

`onChange` is told `late` where it is called from the event log: for a change it threw on, and for each change behind that one. The rows
are then as they are now. `added` is asked only of a change that is not late, and a late one is worked out whole.
