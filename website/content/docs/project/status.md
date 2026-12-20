---
title: Project status
description: What exists today, and what does not.
---

**Nothing is released.** There is no package to install: the packages are in
the repository, and none is published. The server, the browser client and its
packages for React, Vue, Svelte and Solid are built and tested, with
attachments, downstream and the `mofu` command
([Built](/docs/reference/packages#built)). They have not been used in an
app that people use. On Cloudflare itself, the example app was run once, by
hand, in December 2026, with one workspace and one person: sign-in, sync,
files in R2, a K2 stream read into D1, and both searches answered. Nothing
was measured there under load. Work on the native clients has not started.

What exists:

- **The design**: the pages under Concepts and Architecture. It is decided,
  except where a page says otherwise.
- **A draft of protocol version 1**: [the specification](/docs/spec). The
  model writes the test vectors, 109 of them, which do not yet cover every
  case that [Test vectors](/docs/spec/test-vectors) lists.
- **The packages** ([Packages](/docs/reference/packages)): the server on
  Durable Objects, the browser client on SQLocal with Drizzle, the reader for
  D1, and the `mofu` command.
- **Three example apps**: the [Quickstart](/docs/quickstart), an app that
  gains sync where it had data before
  ([Add sync to an app with existing data](/docs/guides/existing-data)), and
  Mofu Workspace ([Meet Mofu Workspace](/docs/build)). The browser app and the
  server of Mofu Workspace run on these packages in their tests. Its native
  apps compile against declarations, with no client behind them.

What does not exist:

- The native clients: `MofuSQLiteData`, `mofu-room` and `mofu-seaorm`.
- `mofu studio` and `mofu init`.

What is not known yet:

- Several things must be tried before they can be relied on, and most claims
  about cost are measured on a laptop only, or not at all.
  [Open questions](/docs/project/open-questions) lists them.

The [Roadmap](/docs/project/roadmap) covers what comes next.
