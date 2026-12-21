---
title: Packages
description: Choose the runtime and optional features for your application.
---

Mofu is pre-release. Resolve the TypeScript packages from this repository's pnpm workspace. Use the local Swift package, Gradle build or Cargo crates for native code. The [integrations matrix](/docs/reference/integrations) lists the runtime boundaries.

## Built

| Package | Role |
| --- | --- |
| `@mofu-sync/orm` | Generated TypeScript clients, typed SQLite queries, subscriptions, tracked writes, `copy` and credential renewal. `/schema` defines tables and `/node` opens Node SQLite. |
| `@mofu-sync/testing` | [Run temporary actors and control network delivery](/docs/sdk/testing) from Node, including native clients. A development dependency. |
| `@mofu-sync/cli` | [Generation, migrations and introspection](/docs/reference/cli). A development dependency. |
| `@mofu-sync/durable-objects` | [Actor, routes, SQL and authorization](/docs/reference/server), hibernating sockets, cross-actor delivery and optional R2. |
| `@mofu-sync/browser` | [SQLite WASM driver](/docs/sdk/browser). The SDK starts it automatically in the browser. Includes backup and import utilities. |
| `@mofu-sync/react`, `@mofu-sync/vue`, `@mofu-sync/svelte`, `@mofu-sync/solid` | [View bindings](/docs/sdk/browser) for queries, requests, actors, partitions and live values. |
| `MofuSync`, `dev.mofusync:mofu-sync`, `mofu-sync` | [Swift, Kotlin and Rust clients](/docs/sdk/clients) with local SQLite, generated APIs, migrations and HTTPS. |

## Optional features

| Package | Role |
| --- | --- |
| `@mofu-sync/auth` | Signed sync credentials and the per-account revocation directory. |
| `@mofu-sync/better-auth` | [Better Auth with D1](/docs/guides/sign-in), session hooks and retried profile delivery. |
| `@mofu-sync/derived` | Maintain computed actor rows and check or rebuild results. See [the inbox](/docs/build/inbox). |
| `@mofu-sync/opfs` | Store attachment bytes in the browser's file system. |
| `@mofu-sync/d1` | Project a stream from many actors into an external D1 index. |
| `@mofu-sync/escrow`, `@mofu-sync/rich-text`, `@mofu-sync/ordered-list`, `@mofu-sync/spatial` | [Optional field types](/docs/sdk/extensions), each with Swift, Kotlin and Rust counterparts. |
| `@mofu-sync/yjs` | TypeScript codec for an explicitly configured Yjs payload. |

## Engine components

`@mofu-sync/definition` contains the Schema IR, manifest, value mappings and wire codecs. `@mofu-sync/client` and `@mofu-sync/server` implement the TypeScript sync state machines. `@mofu-sync/operations` supports the text and list extensions. The model and inspection packages support testing and diagnostics. Start applications with [the ORM](/docs/reference/orm).

## Storage boundaries

A database can be accessed by a compatible app, widget and raw SQLite connection. Let one runtime own the migrations and its private tables. Different platforms exchange data through the actors. Never copy a live sync database as a shortcut to create another device.

See [project status](/docs/project/status) for current limitations and [contributing](/docs/project/contributing) to run the tests.
