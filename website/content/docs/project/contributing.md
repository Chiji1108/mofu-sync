---
title: Contributing
description: How to run the checks, and what a change must keep in step.
---

Nothing is released, and the names and shapes may still change
([Project status](/docs/project/status)). Open an issue or a pull request on
[GitHub](https://github.com/Chiji1108/mofu-sync).

- **Find a hole.** If two devices can end up in different states, or a rule
  cannot be implemented as written, that is the most valuable thing to
  report. Start with [the specification](/docs/spec).
- **Tell us what does not fit your app.** The design was written against
  two real apps. We want to hear about a third that it cannot serve.
- **Fix the wording.** Every page links to its source on GitHub.

## What is where

```
website/     this site: the design and the protocol are its pages
vectors/     the test vectors, written by the model
packages/    the npm packages, the model, and the proposed API of the native clients
examples/    quickstart, todos and workspace: the apps the site's code comes from
scripts/     check-terms.mjs
```

## Install

The repository is one pnpm workspace. `mise.toml` pins Node 26 and pnpm 12;
mise is a convenience, and the same versions installed any other way work too.

```sh
mise install
pnpm install
```

## Run the checks

Each package has its own scripts, and you run them in its folder. There is no
script at the root.

```sh
cd packages/server
pnpm check   # the types
pnpm test    # the tests, with Node's own test runner
```

`packages/inspection` and `packages/api` have `check` only. The tests of
`sqlocal`, `opfs`, `react`, `vue`, `svelte`, `solid` and of the examples open a
browser, and take longer.

On a pull request, `.github/workflows/checks.yml` runs `pnpm check` and
`pnpm test` in the model, in the packages of the server and of the client, and
in `examples/workspace/web` and `examples/todos`; and `pnpm check` in
`packages/inspection`, `packages/api` and `examples/workspace/server`. The
Swift, Rust and Kotlin declarations are compiled by
`.github/workflows/native.yml` when they change.

## Check the docs

| Run | Where | What it checks |
| --- | --- | --- |
| `node scripts/check-terms.mjs` | the root | No file uses a name from before the [terms](/docs/spec/terms) were settled |
| `pnpm check` | `packages/api` | The proposed API compiles, and every code block on the site that names a file is in that file of an example |
| `pnpm check` | `website` | The site's own code compiles |

A code block that carries a file name, such as `title="server/workspace.ts"`,
must be in that file of `examples/workspace`, or of `examples/todos` or
`examples/quickstart` where the name begins with one of those. Change the
example first, then the page.

## Keep the specification, the model and the code in step

[The specification](/docs/spec), the model in `packages/model` and the code
say the same thing. A change to one of them changes the others in the same pull
request.

- The vectors are written by the model, not by hand: `pnpm vectors` in
  `packages/model` writes `vectors/` again
  ([Test vectors](/docs/spec/test-vectors)).
- The tests of the server and of the client run them alongside the model, and
  fail where they differ from it ([Built](/docs/reference/packages#built)).
- A page that says what is built, or what was tried, is corrected in the pull
  request that changes it.
