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
| The browser client, with packages for React, Vue, Svelte and Solid | yes | yes ([Built](/docs/reference/packages#built)) |
| The `mofu` command: `generate`, `check` and `breaking` | yes | yes ([CLI](/docs/reference/cli)) |
| The native clients: `MofuSQLiteData`, `mofu-room`, `mofu-seaorm` | yes | no: their API is declared in `packages/api` and compiled, with nothing behind it |
| From one sync actor to another, through the app's own calls | yes | as a trial, `copy`, which the example uses ([Trials](/docs/reference/packages#trials)) |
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
| A history of every change (Basin) | An app that needs one writes it from `onChange`. What Mofu could promise about it is a question of its own |
| `mofu studio` | The drawings from the figures, on a real app: a sync actor and its devices, watched as they are. The figures draw a snapshot and events whose types (`packages/inspection`) name nothing of the model, so that a running app can be drawn the same way. There is no way yet to ask an actor from outside what it holds. When it is built: watching is asked for and never on by default, an actor that is not watched does no more work for it, a deployed actor is watched read-only by someone the app's own server lets in, and the app decides what of its users' data is shown |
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

**Done**, in the order it was done:

1. The model of the protocol, and the vectors it writes ([the protocol](/docs/spec),
   [Test vectors](/docs/spec/test-vectors)). The protocol is built on three rules that hold in the model
   ([Confirmed and pending](/docs/architecture/confirmed-and-pending)). There are 109 vectors. They do not cover
   every case that page lists, and none is of encoded messages.
2. The client API, written down as types for every client before the first was built, so that the first does not
   settle something the others cannot follow ([The proposed API](/docs/reference/packages#the-proposed-api)).
3. The server and the browser: `@mofu-sync/server`, `@mofu-sync/durable-objects`, and `@mofu-sync/client` with
   `@mofu-sync/sqlocal` and `@mofu-sync/drizzle`. Server, client and model share one language: the model runs
   alongside the real implementation in their tests ([Built](/docs/reference/packages#built)). Built with them:
   - partitions, pages, rows that follow a row ([Where a row belongs](/docs/architecture/placement)), and rows that
     exclude someone;
   - who may connect and write ([Access control](/docs/concepts/access-control)), and a token for a client that has
     no cookie, which is how a native client says who is asking ([Sign users in](/docs/guides/sign-in));
   - counters, set and map columns, and columns that merge, with `@mofu-sync/yjs`
     ([Conflict resolution](/docs/architecture/conflicts));
   - `atomic()`: writes of one device to one sync actor that are applied all or none;
   - the messages of a socket as Protobuf ([the protocol](/docs/spec));
   - keepalive, `ping` and `pong` ([Staying connected](/docs/spec/keepalive));
   - the `mofu` command: `mofu generate`, with `--watch`, `mofu check` and `mofu breaking`
     ([CLI](/docs/reference/cli));
   - `@mofu-sync/react`, `@mofu-sync/vue`, `@mofu-sync/svelte` and `@mofu-sync/solid` for the screen.
4. The example app in a browser, on these packages and nothing in their place
   ([Meet Mofu Workspace](/docs/build)), with search in a workspace ([Search a workspace](/docs/build/search)). On a
   developer's own machine it runs in full except for the stream and the search by meaning
   ([Scope and limitations](/docs/build#scope-and-limitations)). On Cloudflare itself it was run once, by hand, in
   December 2026, with one workspace and one person; nothing was measured there. The
   [Quickstart](/docs/quickstart) is a smaller app, in `examples/quickstart`.
5. Downstream: the actor delivering to a stream, then `@mofu-sync/d1` and its reader. The delivering was built
   alongside the model and in workerd. The reader was built alongside actors of the server's core, with a stand-in for
   K2 and the D1 that Miniflare runs. On Cloudflare, rows were delivered to a K2 stream and read once, by one small
   workspace. The search by meaning is the example's own code, and found one message there.
6. Attachments ([their page](/docs/architecture/attachments)), on the server and in the browser client. The server
   was built alongside the model and with the R2 that Miniflare runs. The client was built against that server and
   `@mofu-sync/opfs` in Chrome. The example sent files to R2 on Cloudflare once.

**Not done**, in the order planned:

1. `MofuSQLiteData`. First tried in Pochical's iPhone app, with its widget, which reads and writes the same database
   from another process.
2. `mofu-room` (Room 3.0 and later): the second native client, tried against the first on the vectors and in the
   example app.
3. `mofu-seaorm` (SeaORM 2.0 and later), for desktop apps. Deadlock字幕 uses it (Rust only, small data, sync not yet
   released).
4. In each native client: pages, partitions, rows that follow a row, and attachments.
5. Several sync actors per device, in an app that people use. Pochical moves its data over last: it has users, and
   when it moves, its clock-based ordering is replaced by the rule in
   [Conflict resolution](/docs/architecture/conflicts).

Nothing of the native clients is started. The browser cannot test how Mofu sits inside each native library: whether
triggers may be created on Room's tables, whether a write from outside reaches a library's observers, how a
widget's process behaves. Those questions come up with each client, separately
([Open questions](/docs/project/open-questions)).

`mofu studio` and `mofu init` are not built, and are not in version 1 (see the table above).

Clients for other SQLite libraries (GRDB alone, sqlx alone, rusqlite, Expo, wa-sqlite alone) wait until someone
needs one. So does a binding for another host, such as Rivet Actors, if that host can provide what the server uses
([Decisions](/docs/project/decisions)). [Integrations](/docs/reference/integrations) shows where each stands.
