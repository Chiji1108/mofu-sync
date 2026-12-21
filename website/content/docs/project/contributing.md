---
title: Contributing
description: Verify generated clients, protocols, examples and site content.
---

Use Node 26 and pnpm 12 from `mise.toml`. Install Chrome for browser tests. From the repository root run the relevant package checks before the complete workspace.

```sh
pnpm install --frozen-lockfile
pnpm -r check
pnpm -r test
node scripts/check-terms.mjs
pnpm --dir website build
```

## Check a schema change

Run `pnpm exec mofu migrate --name your_change` in the project that owns the schema. Run `generate --check` and `check` with the same CLI. Commit reviewed SQL and generated sources. A change to the generator may require regenerating every example as well as the fixtures in `packages/derived/test` and `packages/durable-objects/test`.

## Native tools

Use Swift 6.1 or later with an Apple SDK, JDK 25 and Gradle 9.9.4 for the sample builds, and a Rust toolchain with Cargo and the 2024 edition. The Android application tests additionally require the Android SDK. The Swift, Kotlin and Rust test commands below each start a local Worker. The last three tests use all three toolchains.

```sh
node --test native/test/*.test.ts
node native/test/run.ts swift test
node native/test/run.ts gradle -p native/kotlin test --console=plain
node native/test/run.ts cargo test --manifest-path native/Cargo.toml --all-features
node native/test/interop.ts
node native/test/calendar.ts
pnpm --dir examples/workspace/web run test:native
```

See `native/README.md` in the repository for emulators and optional remote verification. No cloud deployments are required for ordinary checks.

## Documentation

The site lives in `website`. Run `pnpm --dir website check` for type checking, example excerpts and internal links. A code block with a file title must match the indicated example. Mark omitted portions with `// ...` on a line of its own. Run the production build after editing navigation or generated type tables.
