---
title: Project status
description: What exists today, and what does not.
---

**Nothing is released.** There is no package to install. The server, the browser's client and its hooks for React
are built and tested, but for attachments and a few smaller things
([Built](/docs/ecosystem/packages#built)). They have not been used in an app that people use, and on Cloudflare itself only an earlier
build of the server was run, briefly: what is told downstream and what reads it have met no stream of K2 and no D1 there. The native clients are not begun.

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
