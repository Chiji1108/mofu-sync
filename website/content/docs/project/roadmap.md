---
title: Roadmap
---

## What version 1 is

**Sync, on Durable Objects alone.** Everything up to the line needs a Durable Object with its SQLite and the device, and
nothing else. What is below it is in version 1 too, and an app adds it or does not.

| | In version 1 | Built |
| --- | --- | --- |
| The protocol, its vectors and its model | yes | the model, and a first set of vectors |
| The server: rows, conflicts, checks, visibility, pages, partitions, presence | yes | yes ([Built](/docs/reference/packages#built)) |
| The browser's client, with hooks for React | yes | yes, but for [a few things](/docs/reference/packages#not-there-yet) |
| The native clients: `MofuSQLiteData`, `mofu-room`, `mofu-seaorm` | yes | no |
| From one sync actor to another, by the app's own calls | yes | in the example, with what it needs of Mofu |
| Ending a sync actor | yes | yes |
| *Added by the app that wants it* | | |
| Attachments, in R2 | yes | on the server and in the browser's client, with the R2 that Miniflare runs, and on Cloudflare once, by hand, in December 2026, with one workspace and one person; not in the native clients |
| Telling a stream of the rows (K2) | yes | yes; a stream of K2 was told once, by one small workspace |
| A projection in D1, and the search across actors | yes | yes, with the D1 that Miniflare runs; on Cloudflare it read that one workspace |
| Search by meaning (Workers AI, Vectorize) | yes, as code of the example app | the code; on Cloudflare it found one message by its meaning, and no more was asked of it |

**After version 1**, none of it ruled out by what version 1 does:

| | Why it can wait |
| --- | --- |
| Setting a sync actor back in time, and the place outside it which that needs | Version 1 says it is not supported, and what goes wrong ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)). What the protocol asks of an actor that was set back is written already |
| `since`: asking an actor what came after a version | An actor that follows another takes the whole of its part, and a projection is told ([From one sync actor to another](/docs/architecture/actor-to-actor)). It can come when something is found that is too large for that |
| Copies of an actor in R2, for a new device to start from | It makes a first connection cheaper and changes nothing else ([Reserved](/docs/spec/reserved)) |
| A history of every change (Basin) | An app that needs one writes it from `changed`. What Mofu could promise of it is its own question |
| `mofu studio` | The figures' drawings on a real app ([Observing](/docs/architecture/observing)): a sync actor and its devices, watched as they are. An actor has no way to be asked what it holds from outside, and who may ask is to be settled first |
| `mofu init` | What it would write is the app's own files, which differ by its framework and its SQLite library, and change while the API does. The tutorial is the way in until then |
| Other SQLite libraries, other hosts, other streams and databases | See below |

### Does it hold without what was left out

Asked before `since`, the control plane and the copies were taken out:

| | How it is done | What was tried |
| --- | --- | --- |
| **Filling a projection the first time** | Each actor tells every row as a new pass; the app goes through its own list of actors | The model, from any state of the projection |
| **Recovering**, after the stream was away, the reader was away, or the projection was lost | The same | The model: records lost, late, twice, out of order |
| **Building the index of meanings again** | From the projection. No actor is woken | The example's code on Node's SQLite: 300 random histories, stopped anywhere |
| **Large data** | 5 MB a call, and devices are answered in between | The server's core on Node's SQLite: 200,000 rows of 1 KB, a tenth changed meanwhile, 5.2 seconds of work in 48 calls |
| **More than 10 GB of projection** | Fewer columns, or several databases, by the app | Not tried: it is D1's limit |

On Cloudflare none of it has run: K2, D1, Vectorize and Workers AI were read about, and not used together.

## The order

1. The protocol and its vectors ([the protocol](/docs/spec), [Test vectors](/docs/spec/test-vectors)).
   The protocol is written on three rules that hold in a model
   ([Confirmed and pending](/docs/architecture/confirmed-and-pending));
   what the model leaves out comes first, then the vectors.
2. The client API, written down for every client before the first is
   built, so that the first does not settle what the others cannot
   follow ([The proposed API](/docs/reference/packages#the-proposed-api)).
3. The server and the browser: `@mofu-sync/server`,
   `@mofu-sync/durable-objects`
   and `@mofu-sync/client` with `@mofu-sync/sqlocal`, `@mofu-sync/drizzle`, and `@mofu-sync/react`,
   `@mofu-sync/vue`, `@mofu-sync/svelte` and `@mofu-sync/solid` for the screen.
   Server, client and model are one language: the rule for applying a change
   is one function used on both sides, the model is run against the real
   thing, and a change of design is tried in a day. The example app in a
   browser is its first user, and is to be the demo on this site.
   **The example runs on these packages and nothing in their place** ([How it is checked](/docs/reference/packages#built)), and its tests run its own Worker with the D1 and R2 that Miniflare runs: one from signing up to a file read by another person, one its screens in a Chrome with a file among them. On one's own machine it runs whole but for the stream and the search by meaning, with its own sign-in and files
   ([Scope and limitations](/docs/build#scope-and-limitations)). On Cloudflare itself it was run once, by hand, in December 2026, with one workspace and one person; nothing was measured there.
4. Downstream: the actor's telling of a stream, then `@mofu-sync/d1` and its reader, then the example's search by meaning. **The actor's telling and the reader are built**, the telling beside the model and in workerd, the reader beside actors of the server's core with something that stands for K2 and the D1 that Miniflare runs; and on Cloudflare a stream of K2 was told and read once, by one small workspace. The search by meaning is still the example's code alone, and found one message there. It comes before the
   native clients because what it needs of the actor is small and is best found out while the server is still being written.
5. `MofuSQLiteData`. First tried in Pochical's iPhone app, with its
   widget, which reads and writes the same database from another process.
6. `mofu-room` (Room 3.0 and later): the second native client, tried
   against the first on the vectors and in the example app.
7. `mofu-seaorm` (SeaORM 2.0 and later), for desktop apps. Deadlock字幕
   uses it (Rust only, small data, sync not yet released).
8. Rows that follow a row
   ([Where a row belongs](/docs/architecture/placement)), and pages and partitions in each client
   that exists by then. The server and the browser's client have all three.
9. Attachments ([their page](/docs/architecture/attachments)), on the server and in each client. **The server and the browser's client are built**, the server beside the model and with the R2 that Miniflare runs, the client against that server and `@mofu-sync/opfs` in a Chrome; the example app runs with them on one's own machine, and sent files to R2 on Cloudflare once.
10. Several sync actors per device, in production. Who may connect, and rows that exclude someone, are built
   ([Access control](/docs/architecture/access)). Pochical moves its data over last: it has users, and its clock-based
   ordering is replaced by the rule of [Conflict resolution](/docs/architecture/conflicts) when it does.

What the browser cannot try is how Mofu sits inside each native library:
whether triggers may be made on Room's tables, whether a write from
outside reaches a library's observers, a widget's process. Those are met
at steps 5 to 7, each anew.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite alone) wait until someone needs one. So does a binding for another
host (`@mofu-sync/rivet`), if that host can give what the server uses
([Decisions](/docs/project/decisions)). Where each stands is on
[Integrations](/docs/reference/integrations).
