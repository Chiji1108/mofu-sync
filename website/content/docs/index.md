---
title: Documentation
description: Build local-first apps with SQLite, Cloudflare Durable Objects and one schema for four languages.
---

Mofu gives your app typed SQLite queries, live results and offline writes. A Durable Object coordinates changes for each shared notebook, workspace or account. Define the tables once in TypeScript and generate the SDKs you need.

**Pre-release.** The packages are in the repository. Start with [a local SQLite app](/docs/guides/set-up) or [try sync on two devices](/docs/sdk). Both run without a Cloudflare account.

## Build an app

| Goal | Guide |
| --- | --- |
| Decide whether Mofu fits | [Introduction](/docs/introduction) and [How it works](/docs/how-it-works) |
| Build a local app without a server | [Node, React, Vue, Svelte or Solid](/docs/guides/set-up) and [local ORM](/docs/sdk/local) |
| Define tables and a Worker | [Generate your first SDK](/docs/sdk) |
| Query local SQLite, subscribe and sync | [TypeScript, Swift, Kotlin and Rust](/docs/sdk/clients) |
| Keep existing SQLite data | [Import and migrate](/docs/sdk/sqlite) |
| Read or write from a widget, sync from Apple Watch | [Widgets and watchOS](/docs/sdk/widgets) |
| Add inventory limits, shared rich text, ordering or maps | [Optional sync types](/docs/sdk/extensions) |
| Implement a new type | [Extension API](/docs/sdk/custom) |
| Develop in a browser | [Browser quickstart](/docs/quickstart), [existing data](/docs/guides/existing-data) and [Mofu Workspace](/docs/build) |
| Authenticate clients and revoke a session | [Better Auth with D1 or your own provider](/docs/guides/sign-in) |
| Show shared data on a personal screen | [Copy assignments](/docs/build/actors) and [aggregate a private chat inbox](/docs/build/inbox) |

## Look up a detail

- [Sync actors](/docs/concepts/sync-actors), [conflicts](/docs/concepts/conflicts) and [access control](/docs/concepts/access-control) describe the shared model.
- [Packages](/docs/reference/packages), [CLI](/docs/reference/cli), [limits](/docs/reference/limits), [low-level client](/docs/reference/client) and [server](/docs/reference/server) cover the individual interfaces.
- [HTTPS exchange](/docs/spec/http) and the [protocol specification](/docs/spec) describe the wire format and recovery rules.
- [Status](/docs/project/status), [roadmap](/docs/project/roadmap) and [contributing](/docs/project/contributing) explain what works and how to check it.
