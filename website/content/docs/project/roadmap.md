---
title: Roadmap
---

## Version 1 scope

**Sync, on Durable Objects alone.** Everything above the dividing line in
the table needs only a Durable Object with its SQLite, and the device.
Everything below the line is also in version 1, and an app can add it or
leave it out.

| | In version 1 | Built |
| --- | --- | --- |
| The protocol, its vectors and its model | yes | the model, and a first set of vectors |
| The server: rows, conflicts, checks, visibility, pages, partitions, presence | yes | yes ([Built](/docs/reference/packages#built)) |
| The browser client, with hooks for React | yes | yes, except for [a few things](/docs/reference/packages#not-there-yet) |
| The native clients: `MofuSQLiteData`, `mofu-room`, `mofu-seaorm` | yes | no |
| From one sync actor to another, through the app's own calls | yes | in the example, with what it needs from Mofu |
| Ending a sync actor | yes | yes |
| *Added by the app that wants it* | | |
| Attachments, in R2 | yes | on the server and in the browser client, with the R2 that Miniflare runs, and on Cloudflare once, by hand, in December 2026, with one workspace and one person; not in the native clients |
| Delivering rows to a stream (K2) | yes | yes; rows were delivered to a K2 stream once, by one small workspace |
| A projection in D1, and search across actors | yes | yes, with the D1 that Miniflare runs; on Cloudflare it read that one workspace |
| Search by meaning (Workers AI, Vectorize) | yes, as code of the example app | the code; on Cloudflare it found one message by its meaning, and nothing more was asked of it |

**After version 1.** Nothing version 1 does rules any of these out:

| | Why it can wait |
| --- | --- |
| Setting a sync actor back in time, and the place outside the actor that this requires | Version 1 says that it is not supported, and what goes wrong ([Do not set one back in time](/docs/architecture/actors#do-not-set-one-back-in-time)). What the protocol requires of an actor that was set back is already written |
| `since`: asking an actor what came after a version | An actor that follows another loads the whole of its part, and a projection is told ([From one sync actor to another](/docs/architecture/actor-to-actor)). `since` can come when something turns out to be too large for that |
| Copies of an actor in R2, for a new device to start from | It makes a first connection cheaper and changes nothing else ([Reserved](/docs/spec/reserved)) |
| A history of every change (Basin) | An app that needs one writes it from `changed`. What Mofu could promise about it is a question of its own |
| `mofu studio` | The drawings from the figures, on a real app ([Observing](/docs/architecture/observing)): a sync actor and its devices, watched as they are. There is no way to ask an actor from outside what it holds, and who may ask has to be settled first |
| `mofu init` | It would write the app's own files, which differ by framework and SQLite library, and which change while the API does. Until then, the tutorial is the way in |
| Other SQLite libraries, other hosts, other streams and databases | See below |

### Does it hold without what was left out

These questions were asked before `since`, the control plane and the
copies were removed:

| | How it is done | What was tried |
| --- | --- | --- |
| **Filling a projection the first time** | Each actor delivers every row as a new pass; the app goes through its own list of actors | The model, from any state of the projection |
| **Recovering**, after the stream was away, the reader was away, or the projection was lost | The same | The model: records lost, late, twice, out of order |
| **Rebuilding the index of meanings** | From the projection. No actor is woken | The example's code on Node's SQLite: 300 random histories, stopped anywhere |
| **Large data** | 5 MB per call, and devices are answered in between | The server's core on Node's SQLite: 200,000 rows of 1 KB, a tenth of them changed in the meantime, 5.2 seconds of work in 48 calls |
| **More than 10 GB of projection** | Fewer columns, or several databases, chosen by the app | Not tried: it is D1's limit |

None of the rows above has run on Cloudflare. What ran there was smaller: once, by hand, one workspace's rows were
delivered to K2 and read into D1, and the search across workspaces and the search by meaning each found a message.

## Order of work

1. The protocol and its vectors ([the protocol](/docs/spec), [Test vectors](/docs/spec/test-vectors)).
   The protocol is built on three rules that hold in a model
   ([Confirmed and pending](/docs/architecture/confirmed-and-pending)).
   What the model leaves out comes first, then the vectors.
2. The client API, written down for every client before the first one is
   built, so that the first does not settle something the others cannot
   follow ([The proposed API](/docs/reference/packages#the-proposed-api)).
3. The server and the browser: `@mofu-sync/server`,
   `@mofu-sync/durable-objects`
   and `@mofu-sync/client` with `@mofu-sync/sqlocal`, `@mofu-sync/drizzle`, and `@mofu-sync/react`,
   `@mofu-sync/vue`, `@mofu-sync/svelte` and `@mofu-sync/solid` for the screen.
   Server, client and model share one language: the rule for applying a
   change is one function used on both sides, the model runs against the
   real implementation, and a design change can be tried in a day. The
   example app in a browser is the first user, and is meant to become the
   demo on this site.
   **The example runs on these packages and nothing in their place** ([How it is checked](/docs/reference/packages#built)), and its tests run its own Worker with the D1 and R2 that Miniflare runs: one test goes from signing up to a file read by another person, and one drives its screens in Chrome, with a file among them. On a developer's own machine the example runs in full except for the stream and the search by meaning, with its own sign-in and files
   ([Scope and limitations](/docs/build#scope-and-limitations)). On Cloudflare itself it was run once, by hand, in December 2026, with one workspace and one person; nothing was measured there.
4. Downstream: the actor delivering to a stream, then `@mofu-sync/d1` and its reader, then the example's search by meaning. **The actor's delivering and the reader are built.** The delivering was built alongside the model and in workerd. The reader was built alongside actors of the server's core, with a stand-in for K2 and the D1 that Miniflare runs. On Cloudflare, rows were delivered to a K2 stream and read once, by one small workspace. The search by meaning is still only the example's code, and found one message there. Downstream comes before the
   native clients because it needs little from the actor, and that is best found out while the server is still being written.
5. `MofuSQLiteData`. First tried in Pochical's iPhone app, with its
   widget, which reads and writes the same database from another process.
6. `mofu-room` (Room 3.0 and later): the second native client, tried
   against the first on the vectors and in the example app.
7. `mofu-seaorm` (SeaORM 2.0 and later), for desktop apps. Deadlock字幕
   uses it (Rust only, small data, sync not yet released).
8. Rows that follow a row
   ([Where a row belongs](/docs/architecture/placement)), and pages and partitions in each client
   that exists by then. The server and the browser client have all three.
9. Attachments ([their page](/docs/architecture/attachments)), on the server and in each client. **The server and the browser client are built.** The server was built alongside the model and with the R2 that Miniflare runs. The client was built against that server and `@mofu-sync/opfs` in Chrome. The example app runs with them on a developer's own machine, and sent files to R2 on Cloudflare once.
10. Several sync actors per device, in production. Who may connect, and rows that exclude someone, are built
   ([Access control](/docs/architecture/access)). Pochical moves its data over last: it has users, and when it moves, its clock-based
   ordering is replaced by the rule in [Conflict resolution](/docs/architecture/conflicts).

The browser cannot test how Mofu sits inside each native library: whether
triggers may be created on Room's tables, whether a write from outside
reaches a library's observers, how a widget's process behaves. Those
questions come up at steps 5 to 7, separately for each.

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo,
wa-sqlite alone) wait until someone needs one. So does a binding for another
host (`@mofu-sync/rivet`), if that host can provide what the server uses
([Decisions](/docs/project/decisions)). [Integrations](/docs/reference/integrations)
shows where each stands.
