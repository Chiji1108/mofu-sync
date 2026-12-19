---
title: Documentation
description: Local-first sync between your app's SQLite and Cloudflare Durable Objects.
---

Mofu Sync keeps the SQLite database on a device in sync with the SQLite of a Durable Object, from inside the data
library your app already uses.

**Nothing is released yet.** The Durable Objects server and the browser client are built and tested. The iOS, Android
and desktop clients are designed but not built ([Project status](/docs/project/status)).

## Where to start

| If you want to | Read |
| --- | --- |
| Learn what Mofu is and whether it fits | [Introduction](/docs/introduction) |
| See it sync on your machine | [Quickstart](/docs/quickstart) |
| Understand what happens between two devices | [How it works](/docs/how-it-works) |
| Learn by building an app | [Build Mofu Workspace](/docs/build), in 22 chapters |
| Get one task done | Guides, starting with [Add Mofu to a new app](/docs/guides/set-up) |
| Understand one part of Mofu and what it guarantees | Concepts, starting with [Sync actors](/docs/concepts/sync-actors) |
| Look up an API | API reference: [Packages](/docs/reference/packages), [Client API](/docs/reference/client), [Server API](/docs/reference/server), [CLI](/docs/reference/cli), [Limits](/docs/reference/limits) |
| See how Mofu is designed and what goes over the wire | Internals: Architecture, starting with [Sync actors and identities](/docs/architecture/concepts), and [the protocol specification](/docs/spec) |
| Check where the project stands | [Roadmap](/docs/project/roadmap), [Decisions](/docs/project/decisions), [Open questions](/docs/project/open-questions) |

## How the docs are organized

Each section answers one kind of question. A topic such as partial sync appears in several sections, each time from a
different angle.

- **Getting started** is three pages to read in order: why Mofu, a running example, and how it works.
- **Build Mofu Workspace** is a tutorial. You build one app step by step, for example opening a channel and loading its
  newest messages.
- **Guides** each cover one task: set up a project, sign people in, deploy.
- **Concepts** each explain one part of Mofu from an app developer's point of view: what a conflict is, and what your
  app decides about it.
- **API reference** is for lookups, such as the options `mofu()` takes. It is generated from the packages' own types,
  so it changes when they do.
- **Internals** is for people who work on Mofu or write a client: how a device applies incoming changes, the exact wire
  format, and what is decided and what is still open.
