---
title: Documentation
description: Sync between an app's own SQLite and Cloudflare Durable Objects.
---

Mofu Sync carries changes between the SQLite database an app already
keeps on a device and the SQLite of a Durable Object, inside the data
library the app already uses.

**Nothing is implemented yet** ([Project status](/docs/status)). These
pages are the design, the protocol, and the API as it is meant to read.

## Where to go

| For | Read | What is there today |
| --- | --- | --- |
| What it is, and whether it fits | [What is Mofu Sync?](/docs/what-is-mofu-sync), [Why Mofu?](/docs/why-mofu), [Principles](/docs/principles) | written |
| Learning it by making an app | [Build Mofu Workspace](/docs/build) | eighteen chapters of nineteen |
| Getting one thing done | [Guides](/docs/guides/existing-data) | four, cut from the design pages |
| How it works, and why | Architecture, from [Sync actors and identities](/docs/architecture/concepts) | written |
| What each call takes and gives | API reference: [The client](/docs/reference/client), [The server](/docs/reference/server) | made from the declarations of the proposed API |
| What is sent, exactly | [The protocol specification](/docs/spec) | a draft of version 1 |
| What it sits inside | [Packages](/docs/ecosystem/packages), [Integrations](/docs/ecosystem/integrations) | written |
| Where the project stands | [Roadmap](/docs/project/roadmap), [Decisions](/docs/project/decisions), [Open questions](/docs/project/open-questions) | written |

## How these pages are partitioned

Each part answers one kind of question, and a subject such as partial
sync appears in more than one of them without being said twice.

- **Build Mofu Workspace** teaches, by making one app step by step:
  open a channel and take its newest messages.
- **Guides** each get one thing done for someone who already has an
  app: turn sync on where there is already data.
- **Architecture** explains: how a page of messages stays whole while
  new ones arrive.
- **The API reference and the specification** are looked things up in:
  what `mofu()` takes, what a request for a page holds. The reference is
  made from the declarations of the proposed API, so it changes when
  they do.
