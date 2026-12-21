# Native SDKs

All four clients consume the same generated schema. Swift, Kotlin and Rust each own their SQLite and HTTP implementation. The native libraries share [SQL](sql/mofu) and [wire definitions](../packages/definition/proto). Apps can read, subscribe and write before sign-in. Sync uses HTTPS. A native realtime socket only requests an earlier refresh, and is compiled out on watchOS.

## Use the checkout

From the installed checkout, run `pnpm starter ../tasks --native`. From `../tasks` use `pnpm swift`, `pnpm kotlin` or `pnpm rust`. The build files link to this checkout. Each command runs a local SQLite app with a separate database. With `--from ../app.sqlite` the entry points show the imported schema in memory. See [setup](../website/content/docs/guides/set-up.mdx#run-the-native-clients).

Start with [the Notes schema](../examples/notes/mofu.schema.ts) and [output configuration](../examples/notes/mofu.config.ts). From that directory run `pnpm exec mofu generate`. Use `mofu migrate --name …` for a schema change. With an [existing SQLite file](../website/content/docs/sdk/sqlite.mdx), import a backup using `mofu pull --from app.sqlite`, review the generated definitions and run `mofu check --from app.sqlite --preserve-data` before an additive upgrade.

| Target | Library | Include in the app |
| --- | --- | --- |
| Apple | Local Swift package at the repository root, product `MofuSync` for iOS 17+, macOS 14+, watchOS 10+ and tvOS 17+ | `Mofu.gen.swift`. Link `MofuSwiftUI` only for its environment, query and draft integration. |
| Android or JVM | Gradle `includeBuild` pointing to `native/kotlin`, dependency `dev.mofusync:mofu-sync:0.0.0` for Android API 26+ or JVM 17+ | `Mofu.kt`. Set the package in `mofu.config.ts`. See the [Android example](../examples/notes/android). |
| Rust | Cargo path dependency `mofu-sync` pointing to `native/rust` | `mofu.rs` as a module. Import its `MofuScopes` and `MofuInserts` traits. Enable the `realtime` Cargo feature only if needed. |

Start with the [executable walkthroughs](../examples/notes/clients). Use one file per identity and one primary sync owner per file. The generated scope binds an actor id to a query, subscription, write or sync. Run `client.syncPending()` or Rust `client.sync_pending()` at launch to include offline edits from closed screens. A file is available to the host, so always enforce membership and write permissions in the Worker and actor.

For on-disk databases keep the `.mofu-replica` marker outside transferable backups. Share its path with widgets. See [copy detection and recovery](../website/content/docs/sdk/sqlite.mdx#recover-a-native-copy) before restoring a file.

- [Queries, writes and synchronization](../website/content/docs/sdk/clients.mdx)
- [Multi-table reads, SwiftUI drafts and subscriptions](../website/content/docs/sdk/requests.mdx)
- [Typed ids, temporal values and relationships](../website/content/docs/sdk/relationships.mdx)
- [Delivery, refusals and pagination](../website/content/docs/sdk/delivery.mdx)
- [Shared widget storage](../website/content/docs/sdk/widgets.mdx) and [file transfers](../website/content/docs/sdk/files.mdx)
- [Optional extensions and dependencies](../website/content/docs/sdk/extensions.mdx)
- [Network faults, replay and multi-device tests](../website/content/docs/sdk/testing.mdx)

## Verify locally

Use Node 26, pnpm 12, Swift 6.1 or later with an Apple SDK, JDK 25, Gradle 9.9.4 and a recent Rust toolchain supporting edition 2024. Run from the repository root. The Android projects also use Android SDK platforms 37 and 37.1. No deploy or login is required for these tests.

```sh
pnpm install --frozen-lockfile
pnpm --filter @mofu-sync/testing test
node --test native/test/*.test.ts
node native/test/run.ts swift test
node native/test/run.ts gradle -p native/kotlin test --console=plain
node native/test/run.ts cargo test --manifest-path native/Cargo.toml --all-features
node native/test/starter.ts
node native/test/interop.ts
node native/test/concurrent.ts
node native/test/calendar.ts
pnpm --dir examples/notes adopt --native
pnpm --dir examples/workspace/web run test:native
```

`run.ts` starts local Durable Objects and supplies their URLs to the process. Running the test binaries alone skips network cases. Each flow uses separate replicas and synthetic data.

- `interop.ts` passes a document and an inventory ledger through all four clients.
- `concurrent.ts` holds three native pushes while TypeScript commits an edit. It delivers the Kotlin push twice and loses the Swift reply. Pass the command names in the desired delivery order, for example `node native/test/concurrent.ts swift,cargo,gradle`.
- `calendar.ts` exercises typed dates, partial relationships and a device-only reminder.
- Workspace signs in through Better Auth, uses D1 and R2, and interrupts multipart uploads.

## Apple simulators

Set `UDID` to a dedicated iPhone or watch simulator from `xcrun simctl list devices available`. Run the four-language calendar exchange with Swift on the selected simulator. The command supplies local Worker URLs and runs the full Swift package suite on that destination.

```sh
MOFU_APPLE_UDID="$UDID" node native/test/calendar.ts
```

To use a dedicated Xcode build directory, also set `MOFU_DERIVED_DATA`. Leave `MOFU_APPLE_UDID` unset for the faster host-only exchange. The iOS suite also hosts a SwiftUI view, keeps its state alive across account and filter changes, and checks every evaluation for rows belonging to the previous scope. For an offline, editable preview open [CalendarPreview.swift](../examples/calendar/apple/CalendarPreview.swift) in the Swift package.

For the WidgetKit sample, boot a dedicated iPhone simulator and install XcodeGen. The test installs a temporary app, reads a timeline entry, invokes the intent and syncs the offline write. It removes the test app on exit. It does not automate a tap in the widget gallery.

```sh
(
  cd examples/notes/apple
  xcodegen generate
  xcodebuild build -project Notes.xcodeproj -scheme Notes -configuration Debug \
    -destination "id=$UDID" -derivedDataPath "$TMPDIR/mofu-widget"
)
node native/test/apple.ts "$UDID" "$TMPDIR/mofu-widget/Build/Products/Debug-iphonesimulator/Notes.app"
```

The simulator cannot establish the background time or networking behavior of a physical watch. See [Apple TN3135](https://developer.apple.com/documentation/Technotes/tn3135-low-level-networking-on-watchOS). The [native workflow](../.github/workflows/native.yml) also compiles the watchOS device SDK with app extension restrictions and checks its imported symbols for WebSockets.

## Android emulator

Use a fresh emulator and set `ANDROID_HOME`. Pass its exact serial as shown by `adb devices`.

```sh
node native/test/android.ts emulator-5554
```

Two instrumentation suites install temporary packages. The Notes test uses `adb reverse` for the local Worker, exercises a widget in its own process and checks that a second database receives the write after a conflicting local title is fixed. The Compose tests observe the calendar with and without an actor and check the first frame after an account, file or filter change, error recovery, lifecycle pause, resume and cancellation.

[Compose](compose) is optional. Include `native/compose` in the app’s Gradle build and depend on `dev.mofusync:mofu-compose:0.0.0`. See the [local calendar](../examples/calendar/android/CalendarState.kt) and the [connected channel](../examples/workspace/android/src/main/kotlin/ChannelScreen.kt). The widget stays on the core library.

## Optional Cloudflare verification

`node native/test/cloudflare.ts --deploy` uses the signed-in `cf` account. It creates a disposable Worker with a random name, token and Durable Object namespace. It allows two minutes for [routing to propagate](https://developers.cloudflare.com/workers/observability/errors/) before running the clients. One successful request can precede a 404 on another connection. It checks scoped upserts, private fields, search, a recursive query, local conflicts and rejection recovery, runs native sync tests, then deletes the deployment and checks that it is gone. Set `MOFU_WATCH_UDID` to include a watch simulator. This creates real resources and may incur charges. Review the reported Worker name if a cleanup attempt fails.

Add `--repeat-http` to run the Kotlin HTTPS round trip four more times on the same deployment. Each run uses a fresh actor. A [one-shot sync](../website/content/docs/sdk/clients.mdx#retry-a-short-refresh) retries a transient HTTP status once. The local tests in `run.ts` also consume an accepted reply before returning a synthetic 503 to each native SDK and check the value on another replica.
