---
title: Documentation
description: Sync between an app's own SQLite and Cloudflare Durable Objects.
---

Mofu Sync carries changes between the SQLite database an app already keeps on a device and the SQLite of a Durable Object,
inside the data library the app already uses.

**Nothing is released yet.** The server on Durable Objects and the client for a browser are built and tested; the clients
for iOS, Android and desktop are designed and not built ([Project status](/docs/project/status)).

## Where to go

| For | Read |
| --- | --- |
| What it is, and whether it fits | [Introduction](/docs/introduction) |
| Seeing it sync, on your own machine | [Quickstart](/docs/quickstart) |
| What is between two devices | [How it works](/docs/how-it-works) |
| Learning it by making an app | [Build Mofu Workspace](/docs/build), in 22 chapters |
| Getting one thing done | Guides, from [Add Mofu to a new app](/docs/guides/set-up) |
| What a part of it is, and what it promises | Concepts, from [Sync actors](/docs/concepts/sync-actors) |
| What each call takes and gives | API reference: [Packages](/docs/reference/packages), [The client](/docs/reference/client), [The server](/docs/reference/server), [The command](/docs/reference/cli), [Limits](/docs/reference/limits) |
| How it is designed, and what is sent | Internals: Architecture, from [Sync actors and identities](/docs/architecture/concepts), and [the protocol specification](/docs/spec) |
| Where the project stands | [Roadmap](/docs/project/roadmap), [Decisions](/docs/project/decisions), [Open questions](/docs/project/open-questions) |

## How these pages are partitioned

Each part answers one kind of question, and a subject such as partial sync appears in more than one of them without being
said twice.

- **Getting started** is three pages to read in order: why, a thing that runs, and how.
- **Build Mofu Workspace** teaches, by making one app step by step: open a channel and take its newest messages.
- **Guides** each get one thing done: set a project up, sign people in, deploy.
- **Concepts** each explain one part of Mofu to someone who uses it, from an app's point of view: what a conflict is, and
  what the app chooses about it.
- **The API reference** is looked things up in: what `mofu()` takes. It is made from the packages' own types, so it changes
  when they do.
- **Internals** are for someone who works on Mofu or writes a client: how a device takes in what arrives, what is sent
  exactly, and what is decided and what is not.
