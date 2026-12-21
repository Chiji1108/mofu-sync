# Calendar

Use [one account scope](../../website/content/docs/sdk/clients.mdx) for a calendar. A local day can have no pattern, point to a pattern that has not arrived yet, or have a loaded pattern. A device-only reminder stays on its original device.

- [mofu.schema.ts](mofu.schema.ts) declares the ids, date, wall time, instant, optional reference, enum, index and sync rules.
- [relations.ts](relations.ts) observes patterns, days, assignments and coworkers in one local query. Run `pnpm --dir examples/calendar test` to follow a missing coworker as it arrives.
- [CalendarRequest.swift](apple/CalendarRequest.swift) reads the visible days and related data in a single SQLite snapshot. Its input date range also identifies the subscription.
- [CalendarState.kt](android/CalendarState.kt) observes the same calendar snapshot from a Compose screen. The Android instrumentation suite exercises it on a local database.
- [CalendarScreen.swift](apple/CalendarScreen.swift) consumes a request with the optional `MofuSwiftUI` package. Supply `CalendarScreen(dates: range).mofu(account)` in the host. Start `account.hold()` separately while foregrounded.
- [PatternEditor.swift](apple/PatternEditor.swift) commits a draft and displays local, delivery and connection state separately.
- [CalendarPreview.swift](apple/CalendarPreview.swift) creates a fresh in-memory database. Open the root Swift package in Xcode and use the preview canvas to edit the morning shift. The other dates show an unassigned shift and a missing reference. The preview uses no account credentials or network.
- [worker.ts](worker.ts) uses a private test token and permits only the matching account id. Use the [authentication guide](../../website/content/docs/guides/sign-in.mdx) for real accounts.

## Run the round trip

From the repository root with the [native tools](../../native/README.md) installed, run the following commands.

```sh
pnpm --filter @mofu-sync/example-calendar check
node native/test/calendar.ts
```

Set `MOFU_APPLE_UDID` to run the Swift step on a dedicated iOS or watchOS simulator. A temporary local Worker accepts POST exchanges over loopback HTTP. TypeScript writes a leap day and a shift. Swift fetches the missing target and moves the day. Kotlin changes the time. Rust edits the label. TypeScript reads back the merged result and verifies that its private reminder survived. Each native client tests deduplication of missing references and rejection of a reference from another account.

The relay checks the four POSTs on each native step. The first pull loads the days. One request asks for all missing patterns. A second pull reconciles the local batch before the push. Any WebSocket upgrade fails the test.

The example includes a schema, reusable views, an Xcode preview and an integration test. Embed the views in an app to use a real account. See [screen subscriptions](../../website/content/docs/sdk/requests.mdx) and [partial relationships](../../website/content/docs/sdk/relationships.mdx).
