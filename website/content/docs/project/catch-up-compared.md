---
title: Catch-up, compared
---

How an actor knows what a device missed, and how it sends much of it, was looked at again when parts were found that never end
([Open](/docs/spec/open)). Four ways were built on one core and run in workerd. This says what came of it, and
what is proposed. Nothing here is decided yet.

| | What the actor keeps | How much is sent |
| --- | --- | --- |
| **rows** | a version in each row, an index on it, and tombstones. As it is now | the rows as they are at each part. What is written meanwhile comes again |
| **still** | the same, and while someone is sent parts, a copy of each row that is written over before it was sent (copy on write) | the rows as they were at one version. Then what has changed since, in the same way |
| **log** | each transaction with its values, beside the rows | the rows as they are, and then every change since, one by one |
| **keys** | each transaction as the keys it wrote, in place of the index | as *rows* |

## Was a log of every change too much?

It did four things at once, and only one of them needed it:

| What it was for | What that needs | Now |
| --- | --- | --- |
| which rows changed | a version in each row says it | the rows and tombstones |
| telling `changed` again after it threw | what it was not told | the event log, written only then |
| delivering downstream | each change, until it is delivered | the event log, where there is a destination |
| catching up in bounded memory, and to an end | one moment that stays while it is sent | open |

The last it did not do either. Catch-up read the values from the rows, and all of it was sent in one turn, which came to an end by holding
everything in memory. So bringing that one back as it was would not mend what was found.

With a destination downstream an app pays for a log again, in the event log. Only such an app does.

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

The three built for this read a row again before it is written, which the core need not.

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

## What is proposed

**Keep no log of changes, and send what is large as it was at one version: *still*.**

- It is the only one in which a device always comes to show something, needs a bounded room, and is not told what was taken back before it began.
- It costs nothing while no one is sent parts, which is nearly always.
- It takes two rules from the device, which is built four times, and adds to the server, which is built once.
- The messages stay as they are.

A log of values is cheaper for transactions of many rows, and dearer for those of one, of which a chat or a list of tasks is made. That is no reason
to have one. If writes of many rows become what costs most, a log of keys can take the place of the index later, with no message changed.

What was looked at and is not proposed: **parts that grow** end only where waiting between parts is what takes the time, and on a slow link it is the bytes;
then they grow to the size of the tables. **Writers that wait** let one slow phone hold everyone up. **Begun again from a copy** kept elsewhere
is the same question again, for what changed since the copy.

Still to be done for it:

- A device that stops asking keeps copies in the actor. So there has to be a time after which its socket is closed.
- Paged tables, partitions and rows that follow others have not been tried.
- A device that is behind for long may push before it is up to date. That its base versions are then old is as for any device that was away, and is to be gone through in
  the model.
- Memory and time on Cloudflare.

## How it was checked

`packages/server/test/ways.ts` has the three others on the core. In random histories (`ways.test.ts`, 20,000 for each way and each of two sizes of a part) the app writes between any two
parts sent to two devices, they connect again, the actor is begun again, and the two logs are trimmed as they go. Whenever a device takes something in, it must hold exactly what the actor held at
that version. All four do. For *still* the device has no rule but to join the parts, and the test fails if a row is said twice.

Broken on purpose in seven ways, the trials fail. One break needed two devices at once to be seen, and adding the second found a fault: an
actor waking up dropped copies the second device still needed.

`node test/compare.ts` in `packages/durable-objects` makes the tables again.
