# Fieldbook

A page contains editable rich text, a checklist, an optional location and a custom color. A separate stock row tracks consumption rights for the active installation. The application imports only the packages declared in [the schema](mofu.schema.ts).

## Run the four-language exchange

Install the [native toolchains](../../native/README.md) and run from the checkout root. These commands use synthetic data and a temporary loopback Worker.

```sh
pnpm install --frozen-lockfile
pnpm --dir examples/fieldbook check
node native/test/interop.ts
node native/test/concurrent.ts
```

[interop.ts](../../native/test/interop.ts) passes the same page through TypeScript, Swift, Kotlin, Rust and back. Each SDK changes it using its own generated types. [concurrent.ts](../../native/test/concurrent.ts) starts the three native clients together, drops the first Swift receipt and delivers Kotlin's batch twice. All replicas must agree on the text and marks, the order of the checklist, the color and the remaining four units. See [network faults](../../website/content/docs/sdk/testing.mdx) for other delivery orders.

## Build a custom type

[ColorCode](color) is local to this example. Its [declaration and Worker validator](color/index.ts), [Swift](color/swift/ColorCode.swift), [Kotlin](color/kotlin/src/main/kotlin/ColorCode.kt) and [Rust](color/rust/src/lib.rs) implementations agree on `#RRGGBB`. The [second migration](migrations/0001_page_accent) adds this column to an existing page without changing the first migration.

`pnpm --dir examples/fieldbook generate` prints required modules and refreshes [dependencies.json](sync/dependencies.json). The build files link the example module only for the Fieldbook schema and tests. Follow [Create a sync type](../../website/content/docs/sdk/custom.mdx) to supply another type.

## Allocate rights

[Space](actor.ts) provisions stock and grants rights in trusted transactions. Each grant or consumption needs a stable request id. The [test Worker](../../native/test/field.ts) uses fixed loopback credentials to exercise these rules. Never deploy this fixture. In an app, [bind each installation to a verified session](../../website/content/docs/guides/sign-in.mdx#bind-an-installation-for-escrow) and keep the credential out of transferable backups. See the [extension guide](../../website/content/docs/sdk/extensions.mdx) for restoration and storage limits.
