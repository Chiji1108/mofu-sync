---
title: Project status
description: Implemented features, tests and limits before the first release.
---

**Nothing is released.** Use the packages in this checkout. Their interfaces, schema format and storage may change before publication.

## Running code

- The [schema-first toolchain](/docs/sdk) reads a TypeScript declaration or an existing SQLite schema. It generates a portable Schema IR, migrations, sync contracts, typed clients and a Worker module.
- The server runs in Cloudflare Durable Objects. The generated SDKs run on Node and in browsers, Apple platforms, Android and the JVM, and Rust. HTTPS handles complete bidirectional sync. [Realtime updates](/docs/spec/http#optional-realtime) are optional.
- [Notes](/docs/sdk) exercises anonymous local writes, two-device sync, pages and widgets. [Fieldbook](/docs/sdk/extensions) exercises all four optional types across languages.
- [Calendar](/docs/sdk/requests) combines several tables in one snapshot, with typed references, partial loading and an optional SwiftUI editor. [Record status](/docs/sdk/delivery) tracks pending and rejected changes separately from the network connection.
- [Native attachments](/docs/sdk/files) stage bytes in SQLite and resume transfers to R2. Browser clients can use OPFS.
- [The two-tab demo](/docs/quickstart), [Workspace](/docs/build) and [Inbox](/docs/build/inbox) run on the Mofu ORM. Workspace includes [Better Auth on D1](/docs/guides/sign-in), actor copies, attachments, D1 projection and search code.

## What has been tested

The model produces [protocol vectors](/docs/spec/test-vectors). The server and TypeScript client run against the model and SQLite. Native SDK tests exercise the generated code against SQLite-backed Durable Objects in workerd. A separate interop test passes the same data through all four languages with WebSocket upgrades disabled. See [Contributing](/docs/project/contributing).

Widget flows are exercised with an iOS simulator and an Android emulator. Network tests also run on the watchOS simulator. A temporary Cloudflare Worker was used for HTTPS round trips. These checks do not establish hardware battery life, background scheduling or production capacity.

## What remains open

The native SDKs use their own SQLite connections. The native SDKs do not implement every feature of the browser client. The browser's presence and broadcast APIs require the full realtime socket. Long collaborative histories need application-level limits. The CLI does not infer destructive migrations or install arbitrary dependencies.

See the [roadmap](/docs/project/roadmap) and [open questions](/docs/project/open-questions) for deployment and compatibility work.
