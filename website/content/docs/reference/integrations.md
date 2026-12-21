---
title: Integrations
description: Supported runtimes, user interfaces and service boundaries.
---

## Device runtimes

| Platform | Storage | Reactive results | Network |
| --- | --- | --- | --- |
| Browser | SQLite WASM and OPFS | [React, Vue, Svelte and Solid](/docs/sdk/browser), live values | HTTPS, optional full WebSocket |
| Node 26 | `node:sqlite` | Live values | HTTPS, optional WebSocket |
| Apple platforms | System SQLite | Swift asynchronous sequences | URLSession HTTPS, optional change notifications outside watchOS |
| Android and JVM | AndroidX bundled SQLite | Kotlin Flow | OkHttp HTTPS, optional change notifications |
| Rust | rusqlite | Async subscriptions | reqwest HTTPS, optional `realtime` feature |

Use the [native examples](/docs/build/native-apps). The watchOS SDK performs two-way sync using only HTTPS. A widget can commit to a [shared file](/docs/sdk/widgets) without maintaining a connection. Offline access to previously downloaded rows is independent of login expiry.

## Existing databases

[Import the schema](/docs/sdk/sqlite), then review each inferred type and migration. Keep existing SQL and UI code where useful. Changes made through SQLite triggers survive a process restart. Notification latency depends on the adapter. Node exposes `notify()` for changes outside its transaction API. Test your own observers and external writers.

## Services

Durable Objects and their SQLite storage are sufficient for basic sync. A Worker verifies the caller. Add [D1 for Better Auth](/docs/guides/sign-in), R2 for [large files](/docs/concepts/attachments) or a [downstream reader](/docs/concepts/downstream) separately. A deployment using only core sync needs none of these optional services.

[Extension packages](/docs/sdk/extensions) supply portable fields. A custom type requires an implementation for every selected runtime. A third-party database library or code generator cannot infer Mofu's merge semantics from SQL types alone.
