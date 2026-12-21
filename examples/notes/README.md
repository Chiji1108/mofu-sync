# Notes

Start here to try offline writes, subscriptions and HTTP sync with no optional sync types. Use the repository checkout with Node 26 and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm --dir examples/notes demo
```

Run both commands at the repository root. The demo starts a temporary local Durable Object and opens separate SQLite databases for a phone and a laptop. Both finish with five views. Only the phone has the draft. No cloud credentials are required.

Try [full-text search](search.ts) with `pnpm --dir examples/notes search`. The search box in the browser and SwiftUI examples looks in both the title and the private draft. The search index and draft stay on this device.

## Follow a write

1. Edit [mofu.schema.ts](mofu.schema.ts). The [project](mofu.config.ts) selects the Worker and four client targets. The migration history and generated clients are included.
2. Run `pnpm --dir examples/notes exec mofu migrate --name your_change` after a schema change. Check the SQL in [migrations](migrations). Run `pnpm --dir examples/notes check` to verify the generated files, SQL and types. Use `pnpm --dir examples/notes generate` to refresh SDKs without a schema change.
3. Read [demo.ts](demo.ts). A notebook scope supplies the id on insert. The app can open the same SQLite file later with an identity and a server. Subscribe to a local query before requesting sync.
4. Look at [worker.ts](worker.ts) for the actor's access rules. This private demo accepts one secret as a single account. Use a [session verifier](../inbox) before serving real users.
5. For a copy of each group's latest message and unread count in a user's actor, continue with [Inbox](../inbox).

## Upgrade a populated file

Run `pnpm --dir examples/notes adopt` at the repository root. Add `--native` to repeat the upgrade with Swift, Kotlin and Rust installed. The [runner](adopt.ts) creates temporary copies of a two-note [SQLite app](existing.sql) and starts a local Worker. It takes no input database.

1. Read the local schema that `mofu pull` prints in the demo. Compare [the original DDL](migrations/0000_baseline/device.sql) with the [additive migration](migrations/0001_share_notes/device.sql). Existing notes have a null notebook until you share them.
2. The runner checks the upgrade on a copy with `mofu check --from before.sqlite --preserve-data`. Each client opens its own copy with the generated SDK and assigns a notebook to one row with SQL.
3. A backup taken before sharing acquires a separate replica id. The runner repeats the upgrade on that backup. The old view still reads both titles. A fresh device receives only “Coffee ☕”. The runner checks both header fields, the migration history, integrity and foreign keys, then removes the files.

For your own app, follow the [SQLite import guide](../../website/content/docs/sdk/sqlite.mdx) with a backup in a new project.

## Write one SQL query for four clients

Run `pnpm --dir examples/notes queries` from the repository root. [queries.ts](queries.ts) opens in-memory SQLite, observes a [scoped join](queries/noteStats.sql), counts views with a [recursive CTE](queries/viewBuckets.sql) and saves a [local preference](queries/savePreference.sql) with `RETURNING`. The tests in [clients](clients) use those same files. See [typed SQL](../../website/content/docs/sdk/sql.mdx) for parameter types and actor filtering.

## Show the same list in two apps

Run `pnpm --dir examples/notes/web dev` from the repository root for a local notebook. Choose [React](web/react/Notes.tsx), [Vue](web/vue/Notes.vue), [Svelte](web/svelte/Notes.svelte) or [Solid](web/solid/Notes.tsx). Open two tabs and edit a note in either one. Each view uses the same generated SDK, SQLite file and query for the totals. Switch notebooks to change scope. Close the notebook to pause both subscriptions. The [SwiftUI view](clients/NotesList.swift) takes a notebook through the environment.

Run `pnpm --dir examples/notes/web test` to exercise all four views with real SQLite in Chrome. The test inserts a note, increments a counter, writes through SQL and switches notebooks. The Swift command below also compiles the SwiftUI view. Only that view needs the optional `MofuSwiftUI` product.

## Run a native client

Each walkthrough creates a second replica to read the original write. The runner starts a local Worker and supplies its URL to the client. See [toolchain requirements](../../native/README.md).

| Source | Command at the repository root |
| --- | --- |
| [Swift](clients/Notebook.swift) | `node native/test/run.ts swift test --filter notebookWalkthrough` |
| [Kotlin](clients/NotebookTest.kt) | `node native/test/run.ts gradle -p native/kotlin :test --tests dev.mofusync.notes.NotebookTest` |
| [Rust](clients/notebook.rs) | `node native/test/run.ts cargo test --manifest-path native/Cargo.toml -p mofu-sync --test smoke notebook_walkthrough` |

[WidgetKit](apple) and [Android app widgets](android) share their host's file. A watch keeps its own file and syncs using HTTPS. The [native test guide](../../native/README.md) includes dedicated simulator and emulator commands. For existing data, use [the SQLite import guide](../../website/content/docs/sdk/sqlite.mdx) on a backup before upgrading an app.
