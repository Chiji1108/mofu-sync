---
title: Project status
description: What exists today, and what does not.
---

**Nothing is released.** There is no package to install. The server, the browser's client and its packages for React, Vue, Svelte
and Solid
are built and tested, attachments among them, but for a few smaller things
([Built](/docs/reference/packages#built)). They have not been used in an app that people use, and on Cloudflare itself the example app was run once, by hand, in December 2026, with one workspace and one person:
sign-in, sync, files in R2, a stream of K2 read into D1, and both searches answered. Nothing was measured there under load. The native clients are not begun.

What exists:

- **The design**: the pages under Architecture. Decided, except where a
  page says otherwise.
- **An example app** ([Build Mofu Workspace](/docs/build)). Its browser app and its server run on these packages in a test. Its native
  apps compile against declarations.
- **A draft of protocol version 1**: [the specification](/docs/spec). A
  first set of test vectors is written by the model, and is not yet every
  case [Test vectors](/docs/spec/test-vectors) lists.

What is not known yet:

- Several things must be tried before they can be relied on, and every
  claim about cost is unmeasured.
  [Open questions](/docs/project/open-questions) lists them.

What comes next is in the [Roadmap](/docs/project/roadmap).
