# Mofu Sync

Build a local-first app with SQLite on each device and a Cloudflare Durable Object for each shared workspace, document or account. Define the data once in TypeScript. Generate a typed ORM for TypeScript, Swift, Kotlin and Rust, including local migrations and the sync contract. Keep using SQL where it helps.

**Pre-release.** Use this checkout. Packages have not been published.

## Start a local app

From the checkout with Node 26 and pnpm 12, create a standalone project next to the repository.

```sh
pnpm install --frozen-lockfile
pnpm starter ../tasks
cd ../tasks
pnpm start
```

This saves a task to SQLite without login or a server. Add `--native` to generate runnable SwiftPM, Gradle and Cargo projects too. In the new directory, run `pnpm swift`, `pnpm kotlin` or `pnpm rust` with the corresponding [toolchain](native/README.md). For a browser app, use `pnpm starter ../board --ui vue` and run `pnpm dev` inside the new directory. [Choose React, Vue, Svelte, Solid or an existing SQLite file](website/content/docs/guides/set-up.mdx). Keep the checkout alongside the app while packages are linked locally.

## Try two devices

With Node 26 and pnpm 12, run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter @mofu-sync/example-notes demo
```

The [demo](examples/notes/demo.ts) opens two independent SQLite databases and a local Durable Object. Write a note before sign-in, watch it appear on the other device, then add two and three views concurrently. Both devices end at five. The draft stays on the first device. No Cloudflare account is needed.

```ts
import { counter, schema, table, text } from '@mofu-sync/orm/schema'

export default schema({
  notes: table({
    id: text(),
    title: text(),
    views: counter(),
    draft: text().nullable().local(),
  }, { key: 'id', sync: 'notebook' }),
})
```

A row with a null `notebook` stays local. Assign a notebook id to share it. SQLite triggers record changes in the same transaction as the write, including changes from raw SQL and app widgets. The Worker decides who can connect and which writes to accept.

## Start building

- [Define a schema, generate SDKs and deploy a Worker](website/content/docs/sdk/index.mdx) with the [Notes example](examples/notes).
- [Open an existing SQLite database](website/content/docs/sdk/sqlite.mdx) with `mofu pull --from app.sqlite`. Use `pnpm preview --from ../app.sqlite` in an imported starter to test a typed query on a temporary copy. Try `pnpm --dir examples/notes adopt` to migrate an example app, keep two notes and share just one.
- [Browse a backup locally](website/content/docs/sdk/sqlite.mdx#preview-in-a-browser) with `pnpm starter ../viewer --ui vue --from ../app.sqlite`. The generated app starts empty. Pick a backup to read it in memory.
- [Generate typed SQL](website/content/docs/sdk/sql.mdx) from [named queries](examples/notes/queries). Use joins, recursive CTEs and `RETURNING` across all four clients.
- [Query, observe and sync](website/content/docs/sdk/clients.mdx) with TypeScript, Swift, Kotlin or Rust. Each SDK performs full and incremental sync, sends offline edits and recovers lost responses over HTTPS. Realtime WebSockets are optional.
- [Observe a complete screen](website/content/docs/sdk/requests.mdx) in one transaction. The [Calendar example](examples/calendar) combines typed dates, [nested collections and many-to-many joins](website/content/docs/sdk/relationships.mdx), a SwiftUI editor and scoped subscriptions.
- [Inspect a SQLite file and profile queries](website/content/docs/sdk/diagnostics.mdx) with `mofu inspect --from app.sqlite` and `pnpm --dir examples/notes run profile`.
- [Track per-record delivery and pages](website/content/docs/sdk/delivery.mdx), or [send files through R2](website/content/docs/sdk/files.mdx).
- [Share a file with a widget](website/content/docs/sdk/widgets.mdx). See the [WidgetKit and App Intents](examples/notes/apple) and [Android app widget](examples/notes/android) examples. watchOS uses URLSession over HTTPS exclusively.
- [Generate a private Cloudflare Worker](website/content/docs/guides/deploy.mdx) with `pnpm exec mofu worker --name my-private-tasks` after adding sync. Preview the policies with `--dry-run`.
- [Choose extensions](website/content/docs/sdk/extensions.mdx) for bounded counters, collaborative rich text, ordered lists and geospatial queries, or [build your own](website/content/docs/sdk/custom.mdx). In a starter, `pnpm exec mofu add rich-text spatial` links two of them. [Fieldbook](examples/fieldbook) uses all four.

The [protocol](website/content/docs/spec/index.md) is shared. Each language uses its own networking and SQLite APIs. Swift, Kotlin and Rust share [SQLite scripts](native/sql/mofu) and have no cross-language runtime dependency. Sync between SDKs through an actor. Keep each runtime's private storage in its own file.

## Build a multi-user app

- [Workspace](examples/workspace) uses the [same generated schema](examples/workspace/server/mofu.schema.ts) on the web, Apple platforms, Android and desktop. [Follow the tutorial](website/content/docs/build/index.mdx) from local queries through worker authorization and per-person copies.
- [Better Auth with D1](website/content/docs/guides/sign-in.mdx) is optional. Verify your own credentials or use short-lived sync tokens with per-session revocation and a durable profile queue.
- [Inbox](examples/inbox) connects Better Auth, D1 and the User and Group actors. It computes the latest visible message and unread count for each member. One subscription to the user's actor covers many groups. Run `pnpm --dir examples/inbox test`.
- [Todos](examples/todos) upgrades an existing SQLite database, preserves links between lists and items and keeps local rows private until sign-in.

## Verify

To try your own generated server module with two in-memory SQLite devices, [start a temporary Worker in a Node test](website/content/docs/guides/set-up.mdx#test-two-devices-locally). Run `node --test examples/notes/sync.test.ts` for a complete example.

Use [the local network test tools](website/content/docs/sdk/testing.mdx) to reproduce offline edits, reversed requests, lost replies and retransmission against a real Worker.

```sh
pnpm -r check
pnpm -r test
node native/test/run.ts swift test
node native/test/run.ts gradle -p native/kotlin test --console=plain
node native/test/run.ts cargo test --manifest-path native/Cargo.toml --all-features
node native/test/interop.ts
node native/test/concurrent.ts
node native/test/calendar.ts
pnpm --dir examples/workspace/web run test:native
```

The browser tests use Chrome. The [native test guide](native/README.md) covers toolchains, simulators, widgets and the opt-in Cloudflare smoke test. The interop test passes one shared document and an inventory ledger through all four SDKs with WebSocket upgrades disabled.
