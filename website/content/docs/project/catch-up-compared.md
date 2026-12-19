---
title: Catch-up, compared
---

How an actor knows what a device missed, and how it sends much of it, was looked at again when parts were found that never end
([Open](/docs/spec/open)). Four ways were built on one core and run in workerd. This says what came of it.
*Still* was chosen, and is [built](/docs/architecture/server#what-mofu-does-there). *Rows*, as it was then, is what it took the place of.

| | What the actor keeps | How much is sent |
| --- | --- | --- |
| **rows** | a version in each row, an index on it, and tombstones. As it was | the rows as they are at each part. What is written meanwhile comes again |
| **still** | the same, and while someone is sent parts, a copy of each row that is written over before it was sent (copy on write) | the rows as they were at one version. Then what has changed since, in the same way |
| **log** | each transaction with its values, beside the rows | the rows as they are, and then every change since, one by one |
| **keys** | each transaction as the keys it wrote, in place of the index | as *rows* |

## Was a log of every change too much?

It did four things at once, and only one of them needed it:

| What it was for | What that needs | Now |
| --- | --- | --- |
| which rows changed | a version in each row says it | the rows and tombstones |
| telling `changed` again after it threw | what it was not told | the event log, written only then |
| telling what is downstream | what rows have come to | the rows and tombstones, like a device |
| catching up in bounded memory, and to an end | one moment that stays while it is sent | open |

The last it did not do either. Catch-up read the values from the rows, and all of it was sent in one turn, which came to an end by holding
everything in memory. So bringing that one back as it was would not mend what was found.

## Measured

On a laptop, and not on Cloudflare. 200 bytes a row. A log is trimmed by one entry for each that comes.

| Rows read / written | rows | still | log | keys |
| --- | --- | --- | --- | --- |
| A device updates a column | 5 / 3 | 8 / 3 | 8 / 4 | 10 / 4 |
| The app updates 1 row | 5 / 2 | 8 / 2 | 8 / 3 | 10 / 3 |
| The app updates 10 | 41 / 20 | 53 / 20 | 35 / 12 | 46 / 12 |
| The app updates 1,000 | 4,001 / 2,000 | 5,003 / 2,000 | 3,005 / 1,002 | 4,006 / 1,002 |
| The same 10, while one is sent parts | 41 / 20 | 60 / 26 | 35 / 12 | 46 / 12 |
| A device comes back that missed 10 rows | 11 / 0 | 12 / 0 | 1 / 0 | 12 / 0 |
| Stored: 10,000 rows, each written 5 times more, no log trimmed | 3.6 MB | 3.6 MB | 25.7 MB | 5.0 MB |
| 50,000 rows in one transaction: memory | +84 MB | +95 MB | +170 MB | +163 MB |

The three built for this read a row again before it is written. The core, as now built, does not.

**A device that takes 1 MB a second**, while the app writes rows over for a minute. There are 50,000 rows, 18 MB as sent. 5,000 rows a second are more than the device can
take.

| The device | Rows written a second | | rows | still | log |
| --- | --- | --- | --- | --- | --- |
| is new | 0 | first shows something after | 17.8 s | 17.8 s | 18.7 s |
| | 1,000 | | 24.2 s | 17.8 s | 25.4 s |
| | 5,000 | | **never** | 17.8 s | 52.9 s |
| comes back, every row changed | 0 | | 16.5 s | 16.5 s | 3.4 s |
| | 1,000 | | 24.1 s | 16.3 s | 3.4 s |
| | 5,000 | | **never** | 16.3 s | 3.4 s |
| either | 5,000 | has everything, after the writes end | 17 to 20 s | 22 to 23 s | 60 to 63 s |
| either | 5,000 | kept beside the rows, at most | 0 | 8.5 MB | 109 MB |

- **rows** has no end where more is written than the device takes. It is the quickest to be wholly up to date where less is.
- **still** always has one: what it sends was fixed as it began. The device is then behind by what was written meanwhile, and takes that as the next difference, which is
  never more than the tables hold.
- **log** has one too, but the device takes every write, though most were written over since. It falls further behind for as long as the writes go on,
  and what is kept grows with them. A device that comes back shows something soonest, since it goes through each moment it missed.
- The process took much memory in all three where 5,000 rows a second were written: 182 to 194 MB more for a new device, 143 to 149 MB for one that came back. So it is the
  writing that takes it, with what the collector had not freed. At 1,000 a second *still* took more for a new device, 138 MB where the others took 93, in the one run made of each, and why is not known.
- No other device waited more than 66 ms, whichever way.

## What each asks of the rest

| | rows | still | log | keys |
| --- | --- | --- | --- | --- |
| **A device, built in four languages** | sets parts aside; a row may be said again; a delete of one it never had is passed over | sets parts aside and joins them | a version on every change; a change older than the row is passed over; updates of rows it lacks; some parts taken in at once, some not | as *rows* |
| **Room on the device for parts** | no bound: 58 MB were set aside for 18 MB of rows | what the actor held at one moment | the rows, and what was written while they were read | as *rows* |
| **Messages** | `more` and `next` | the same | one more: a moment with more to come | as *rows* |
| **A very large transaction** | in parts | in parts | in parts, and kept whole beside the rows | in parts |
| **Deleted and made again** | a tombstone for each life | the same, each said once | in order, as it was | as *rows* |
| **Away for long** | as long as tombstones are kept | the same | as long as entries are kept, which take far more room | both |
| **What was taken back** | is not sent | is not sent, but for what is taken back while it is being sent | **is sent** to a device that never had it | is not sent |
| **The actor stops or sleeps** | nothing to mend | copies stay until no one needs them | entries are written with the change | the same |
| **On the server, once** | as built | copies, and reading the rows with them: some 100 lines in the trial | entries, their trimming, two ways to send | a log and its trimming, and no order to read all the rows in |

## What was chosen

**Keep no log of changes, and send what is large as it was at one version: *still*.**

- It is the only one in which a device always comes to show something, needs a bounded room, and is not told what was taken back before it began.
- It costs nothing while no one is sent parts, which is nearly always.
- It takes two rules from the device, which is built four times, and adds to the server, which is built once.
- The messages stayed as they were.

A log of values is cheaper for transactions of many rows, and dearer for those of one, of which a chat or a list of tasks is made. That is no reason
to have one. If writes of many rows become what costs most, a log of keys can take the place of the index later, with no message changed.

What was looked at and not chosen: **parts that grow** end only where waiting between parts is what takes the time, and on a slow link it is the bytes;
then they grow to the size of the tables. **Writers that wait** let one slow phone hold everyone up. **Begun again from a copy** kept elsewhere
is the same question again, for what changed since the copy.

Still to be done for it:

- Rows that follow others have not been tried.
- Memory and time on Cloudflare.

## As built, with several devices

50,000 rows of 200 bytes, 14.3 MB as stored, on a laptop. New devices begin one after another, each on 1 MB a second, while the app writes over 1,000 rows a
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

- The last line is from before a rule that was added since: the last device being sent parts is not closed for the room its copies take
  ([What Mofu does there](/docs/architecture/server#what-mofu-does-there)). It was not run again.
- **A copy is shared**, so it grows with how far apart the devices began and not with how many there are.
- A copy is one row written and, dropped, one more. That is the most a change can cost beyond the 2 it always does.
- Nothing was left in any of them once the devices were done or closed.
- The process took 91 to 213 MB more, the most with 20 devices. That is all of workerd with what was not yet collected, and not what Cloudflare counts against the 128 MB a
  Durable Object has. It is the first thing to be measured there.

## On Cloudflare

The actor was deployed on 16 December 2026 and run once for each line, from one machine. New devices ask together for 50,000 rows of 200 bytes
while the app writes 100 rows at a time.

| New devices at once | First view | Rows changed meanwhile | Rows written for each | Copies at most | Slowest write |
| --- | --- | --- | --- | --- | --- |
| 1 | 1.6 s | 1,500 | 2.8 | 0.1 MB | 122 ms |
| 5 | 1.9 to 2.1 s | 1,900 | 3.0 | 0.2 MB | 128 ms |
| 20 | 4.7 to 5.9 s | 1,900 | 2.9 | 0.2 MB | 363 ms |

The actor was not stopped in any of them, as one over 128 MB is, and closed no device. The writes are asked for over the internet, and their time has the way there and back in it.
These devices read as fast as they are sent: slow ones, and a database larger than 14 MB, were not tried there.

Cloudflare's own figures for the same minutes: 466,000 rows written, which is what the runs come to, and memory of 27 MB at the most it sampled, where an idle actor had 4.7 MB. The
samples are few and do not say when they were taken, so the memory while 20 devices were sent to may have been more. It stayed under 128 MB, since nothing was stopped.

## Against files in R2

SurrealDB Earth gives many readers one moment of a large database in another way
([how](https://surrealdb.com/blog/how-one-surrealql-query-scans-10-billion-rows-a-second)): one Durable Object orders the commits, the data is in files in R2 that never change, and a
reader's lease keeps the files of its snapshot from being collected. It was weighed as a whole, and as a source of ideas. The prices are Cloudflare's as published in December
2026; nothing of it was built.

| | SQLite and copies | Files in R2 |
| --- | --- | --- |
| Parts of the design | one Durable Object and one table more | an order, a tail not yet in files, files, their compaction and collection, leases, a cache |
| Judging a change | reads the row where it is, in the transaction | may have to fetch it, so `transaction` and `check` can no longer be synchronous |
| A million updates of one column | 3 million rows written, $3 | about $2 where a hundred go in one file, and compaction; $4.50 for the files alone where each has its own |
| Kept, for each GB a month | $0.20 | $0.0185 |
| Largest actor | 10 GB | no limit that matters |
| Reading by many | one Durable Object | grows with the machines reading |
| Writing by many | one Durable Object | one order still |

- **It answers a question Mofu hardly has.** It spreads the reading of one large database over many machines. A device of Mofu's reads its own SQLite.
- **Taken from it**: a hold on a moment ends by a clock and not with a connection, and one floor, that of the slowest reader, says what may be dropped, of copies and
  tombstones alike.
- **The way stays open for R2 to send a full resync**, as a copy beside the truth. The protocol asks of an actor only one order of versions and the difference since one of them, and a
  copy is a moment with such a version. An actor that nears 10 GB, or more writes than one can take, is first to be split.

## How it was checked

The trials are in [the pull request that compared them](https://github.com/Chiji1108/mofu-sync/pull/94), and were taken out when one was chosen. In random histories (20,000 for each way and each of two sizes of a part) the app writes between any two
parts sent to two devices, they connect again, the actor is begun again, and the two logs are trimmed as they go. Whenever a device takes something in, it must hold exactly what the actor held at
that version. All four do. For *still* the device has no rule but to join the parts, and the test fails if a row is said twice.

Broken on purpose in seven ways, the trials fail. One break needed two devices at once to be seen, and adding the second found a fault: an
actor waking up dropped copies the second device still needed.

What is built is held by `packages/server/test/parts.test.ts`, in the same way and with more that can happen: three devices that also write from their first view on, stop asking and
are closed, an actor that starts without its connections, deletes that expire, and a limit that is met. Every write is applied once, what is counted as kept is
what is there, and nothing is left at the end. Broken on purpose in nine ways, the server's tests fail each time.
