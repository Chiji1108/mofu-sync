---
title: Catch-up, compared
---

How an actor knows what a device missed, and how it sends a large amount of it, was reviewed again after it turned out that sending in parts could go on without end. Four approaches were built on one core and run in workerd. This page records the results.
*Still* was chosen, and is [built](/docs/architecture/server#what-mofu-does-there). It replaced *rows* as it was at the time.

| | What the actor keeps | How much is sent |
| --- | --- | --- |
| **rows** | a version in each row, an index on it, and tombstones. This is how it was | the rows as they are at each part. What is written in the meantime is sent again |
| **still** | the same, plus, while a device is being sent parts, a copy of each row that is overwritten before it was sent (copy on write) | the rows as they were at one version. Then what has changed since, in the same way |
| **log** | each transaction with its values, next to the rows | the rows as they are, and then every change since, one by one |
| **keys** | each transaction as the keys it wrote, in place of the index | as *rows* |

## Was a log of every change too much?

A log of every change did four jobs at once, and only one of them needed it:

| Job | What the job needs | Now |
| --- | --- | --- |
| knowing which rows changed | a version in each row says it | the rows and tombstones |
| telling `onChange` again after it threw | what it was not told | the event log, written only then |
| telling downstream | what the rows have become | the rows and tombstones, as for a device |
| catching up in bounded memory, and finishing | one moment that stays fixed while it is sent | *still*: a copy of each row that is overwritten before a device was sent it |

It did not do the last job either. Catch-up read the values from the rows and sent all of it in one turn, which finished only by holding
everything in memory. So bringing back that log as it was would not fix what was found.

## Measured

Measured on a laptop, not on Cloudflare. Each row is 200 bytes. A log is trimmed by one entry for each entry that is added.

| Rows read / written | rows | still | log | keys |
| --- | --- | --- | --- | --- |
| A device updates a column | 5 / 3 | 8 / 3 | 8 / 4 | 10 / 4 |
| The app updates 1 row | 5 / 2 | 8 / 2 | 8 / 3 | 10 / 3 |
| The app updates 10 | 41 / 20 | 53 / 20 | 35 / 12 | 46 / 12 |
| The app updates 1,000 | 4,001 / 2,000 | 5,003 / 2,000 | 3,005 / 1,002 | 4,006 / 1,002 |
| The same 10, while one device is sent parts | 41 / 20 | 60 / 26 | 35 / 12 | 46 / 12 |
| A device comes back that missed 10 rows | 11 / 0 | 12 / 0 | 1 / 0 | 12 / 0 |
| Stored: 10,000 rows, each written 5 more times, no log trimmed | 3.6 MB | 3.6 MB | 25.7 MB | 5.0 MB |
| 50,000 rows in one transaction: memory | +84 MB | +95 MB | +170 MB | +163 MB |

The three approaches built for this comparison read a row again before writing it. The core, as built now, does not.

**A device that receives 1 MB a second**, while the app overwrites rows for a minute. There are 50,000 rows, 18 MB as sent. 5,000 rows a second are more than the device can
receive.

| The device | Rows written a second | | rows | still | log |
| --- | --- | --- | --- | --- | --- |
| is new | 0 | first shows something after | 17.8 s | 17.8 s | 18.7 s |
| | 1,000 | | 24.2 s | 17.8 s | 25.4 s |
| | 5,000 | | **never** | 17.8 s | 52.9 s |
| comes back, every row changed | 0 | | 16.5 s | 16.5 s | 3.4 s |
| | 1,000 | | 24.1 s | 16.3 s | 3.4 s |
| | 5,000 | | **never** | 16.3 s | 3.4 s |
| either | 5,000 | has everything, after the writes end | 17 to 20 s | 22 to 23 s | 60 to 63 s |
| either | 5,000 | kept next to the rows, at most | 0 | 8.5 MB | 109 MB |

- **rows** never finishes where more is written than the device can receive. Where less is written, it is the fastest to be fully up to date.
- **still** always finishes: what it sends was fixed when it began. The device is then behind by what was written in the meantime, and receives that as the next difference, which is
  never more than the tables hold.
- **log** finishes too, but the device receives every write, although most have been overwritten since. It falls further behind for as long as the writes continue,
  and what is kept grows with them. A device that comes back shows something soonest, because it goes through each moment it missed.
- The process used a lot of memory in all three where 5,000 rows a second were written: 182 to 194 MB more for a new device, 143 to 149 MB for one that came back. So
  the writing uses it, together with what the garbage collector had not yet freed. At 1,000 a second, *still* used more for a new device, 138 MB where the others used 93, in the single run made of each, and the reason is not known.
- No other device waited more than 66 ms, with any approach.

## What each approach requires elsewhere

| | rows | still | log | keys |
| --- | --- | --- | --- | --- |
| **A device, built in four languages** | sets parts aside; a row may be sent again; a delete of a row it never had is skipped | sets parts aside and joins them | a version on every change; a change older than the row is skipped; updates of rows it lacks; some parts applied at once, some not | as *rows* |
| **Space on the device for parts** | no bound: 58 MB were set aside for 18 MB of rows | what the actor held at one moment | the rows, and what was written while they were read | as *rows* |
| **Messages** | `more` and `next` | the same | one more: a moment with more to come | as *rows* |
| **A very large transaction** | in parts | in parts | in parts, and kept whole next to the rows | in parts |
| **Deleted and created again** | a tombstone for each life | the same, each sent once | in order, as it happened | as *rows* |
| **Away for a long time** | as long as tombstones are kept | the same | as long as entries are kept, which take far more space | both |
| **What was taken back** | is not sent | is not sent, except for what is taken back while it is being sent | **is sent** to a device that never had it | is not sent |
| **The actor stops or sleeps** | nothing to repair | copies stay until no one needs them | entries are written with the change | the same |
| **On the server, built once** | as built | copies, and reading the rows with them: about 100 lines in the trial | entries, their trimming, two ways to send | a log and its trimming, and no order in which to read all the rows |

## What was chosen

**Keep no log of changes, and send large amounts as they were at one version: *still*.**

- It is the only approach in which a device always gets to show something, needs a bounded amount of space, and is not sent what was taken back before it began.
- It costs nothing while no device is being sent parts, which is nearly always.
- It removes two rules from the device, which is built four times, and adds to the server, which is built once.
- The messages stayed as they were.

A log of values is cheaper for transactions of many rows, and more expensive for transactions of one row, which is what a chat or a task list consists of. That is no reason
to have one. If writes of many rows become the largest cost, a log of keys can replace the index later, without changing any message.

Considered and not chosen: **parts that grow** finish only where the waiting between parts is what takes the time, and on a slow link it is the bytes;
then the parts grow to the size of the tables. **Writers that wait** let one slow phone hold everyone up. **Starting again from a copy** kept elsewhere
raises the same question again, for what changed since the copy.

Still to be done for *still*:

- Rows that follow others are not in the test of parts (`packages/server/test/parts.test.ts`).
- Slow devices, and a database larger than 14 MB, on Cloudflare ([On Cloudflare](#on-cloudflare)).

## As built, with several devices

50,000 rows of 200 bytes, 14.3 MB as stored, on a laptop. New devices start one after another, each receiving 1 MB a second, while the app overwrites 1,000 rows a
second. One run of each (`pnpm measure several` in `packages/durable-objects`).

| Devices | First view after | Kept at most | Database grew by | Rows written for each change |
| --- | --- | --- | --- | --- |
| none is sent parts | | 0 | | 2 |
| 1 | 17.8 s | 4,366 rows, 1.7 MB | 4.8 MB | 2.9 |
| 5 at once | 17.8 to 17.9 s | 4,461 rows, 1.7 MB | 4.8 MB | 2.9 |
| 5, 4 s apart | 17.7 to 18.3 s | 13,350 rows, 5.2 MB | 9.7 MB | 3.1 |
| 20, 1 s apart | 17.6 to 18.3 s | 18,121 rows, 7.1 MB | 12 MB | 3.2 |
| 1 that stops asking, closed after 20 s | never | 18,836 rows, 7.4 MB | 12.3 MB | 3.9 |
| 5, 4 s apart, 2 MB kept at most | 17.7 to 18.2 s for two; three closed | 5,105 rows, 2 MB | 5.4 MB | 2.9 |

- The last line predates a rule that was added later: the last device being sent parts is not closed for the space its copies take
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)). It was not run again.
- **A copy is shared**, so the copies grow with how far apart the devices started, not with how many devices there are.
- A copy is one row written and, when it is dropped, one more. That is the most a change can cost beyond the 2 it always costs.
- Nothing was left in any run once the devices were done or closed.
- The process used 91 to 213 MB more, the most with 20 devices. That is all of workerd, including what had not yet been collected, and not what Cloudflare counts against the 128 MB a
  Durable Object has. What Cloudflare itself counted is [below](#on-cloudflare).

## On Cloudflare

The actor was deployed on 16 December 2026 and run once for each line, from one machine. New devices ask at the same time for 50,000 rows of 200 bytes
while the app writes 100 rows at a time.

| New devices at once | First view | Rows changed meanwhile | Rows written for each | Copies at most | Slowest write |
| --- | --- | --- | --- | --- | --- |
| 1 | 1.6 s | 1,500 | 2.8 | 0.1 MB | 122 ms |
| 5 | 1.9 to 2.1 s | 1,900 | 3.0 | 0.2 MB | 128 ms |
| 20 | 4.7 to 5.9 s | 1,900 | 2.9 | 0.2 MB | 363 ms |

In none of the runs was the actor stopped, as an actor over 128 MB is, and it closed no device. The writes are requested over the internet, so their time includes the round trip.
These devices read as fast as they are sent to: slow devices, and a database larger than 14 MB, were not tried on Cloudflare.

Cloudflare's own figures for the same minutes: 466,000 rows written, which matches the total of the runs, and memory of 27 MB at the highest point it sampled, where an idle actor had 4.7 MB. The
samples are few and do not say when they were taken, so the memory while 20 devices were being sent to may have been higher. It stayed under 128 MB, since nothing was stopped.

## Against files in R2

SurrealDB Earth gives many readers one moment of a large database in a different way
([how](https://surrealdb.com/blog/how-one-surrealql-query-scans-10-billion-rows-a-second)): one Durable Object orders the commits, the data is in files in R2 that never change, and a
reader's lease keeps the files of its snapshot from being collected. It was evaluated as a whole, and as a source of ideas. The prices are Cloudflare's as published in December
2026; none of it was built.

| | SQLite and copies | Files in R2 |
| --- | --- | --- |
| Parts of the design | one Durable Object and one more table | an order, a tail not yet in files, files, their compaction and collection, leases, a cache |
| Judging a change | reads the row where it is, in the transaction | may have to fetch it, so `transaction` and `check` can no longer be synchronous |
| A million updates of one column | 3 million rows written, $3 | about $2 where a hundred go in one file, and compaction; $4.50 for the files alone where each has its own |
| Kept, for each GB a month | $0.20 | $0.0185 |
| Largest actor | 10 GB | no limit that matters |
| Reading by many | one Durable Object | grows with the machines reading |
| Writing by many | one Durable Object | one order still |

- **It answers a question Mofu hardly has.** It spreads the reading of one large database over many machines. A Mofu device reads its own SQLite.
- **Taken from it**: a hold on a moment ends by a clock and not with a connection, and a single floor, that of the slowest reader, says what may be dropped, for copies and
  tombstones alike.
- **R2 can still be used later to send a full resync**, as a copy next to the truth. The protocol requires of an actor only one order of versions and the difference since one of them, and a
  copy is a moment with such a version. An actor that nears 10 GB, or that gets more writes than one actor can handle, is to be split first.

## How it was checked

The trials are in [the pull request that compared them](https://github.com/Chiji1108/mofu-sync/pull/94), and were removed once one approach was chosen. In random histories (20,000 for each approach and each of two part sizes), the app writes between any two
parts sent to two devices, the devices reconnect, the actor is started again, and the two logs are trimmed as they go. Whenever a device applies something, it must hold exactly what the actor held at
that version. All four approaches pass. For *still*, the device has no rule other than joining the parts, and the test fails if a row is sent twice.

With seven deliberate breaks, the trials fail. One break needed two devices at once to be detected, and adding the second device found a bug: an
actor waking up dropped copies that the second device still needed.

What is built is covered by `packages/server/test/parts.test.ts`, in the same way and with more that can happen: three devices that also write from their first view on, stop asking and
are closed, an actor that starts without its connections, deletes that expire, and a limit that is reached. Every write is applied once, what is counted as kept is
what is there, and nothing is left at the end. With nine deliberate breaks, the server's tests fail each time.
