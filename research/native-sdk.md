# One schema for four local clients

Read on 2026-12-20 UTC. These are design influences. The linked examples and tests describe the behavior Mofu implements.

## A declaration should answer a question about sync

[Jazz](https://jazz.tools/) combines a schema with the infrastructure that hosts shared state. [Jazz Classic's CoValues](https://classic.jazz.tools/docs/react/core-concepts/covalues/overview) make collaborative behavior part of a value's type. This suggests a useful test for a column declaration. Can a developer tell what happens when two disconnected devices edit it?

In [Notes](../examples/notes/mofu.schema.ts), `views: counter()` combines increments, `tags: set()` merges membership changes and `draft: local(…)` stays on one device. TypeScript builds a [data-only schema](../packages/definition/src/schema.ts). Code generation, SQLite migrations and the Worker contract all consume it. Membership rules live in the [Worker](../examples/notes/worker.ts). A new sync type supplies versioned data, a validator and language bindings. [Fieldbook](../examples/fieldbook/mofu.schema.ts) imports four optional packages and a custom color.

## Start from the app's database

Prisma documents [introspection](https://www.prisma.io/docs/orm/prisma-schema/introspection) and [baselining](https://www.prisma.io/docs/orm/prisma-migrate/workflows/baselining) as separate steps. A declaration inferred from SQLite can describe existing storage without knowing the intended meaning of an integer or text column. Surface that uncertainty before changing it.

The [adoption example](../examples/notes/adopt.ts) starts with populated SQLite, inspects the baseline and adds an actor column. A transaction assigns one row to an actor after the tracking triggers exist. Every SDK checks that a second device sees that row and the other row stays local. An existing ORM or a widget can keep writing through ordinary SQL.

## Subscribe to a whole screen

[Convex queries](https://docs.convex.dev/functions/query-functions) give developers a unit of reactive work. A [calendar request](../examples/calendar/apple/CalendarRequest.swift) needs days, patterns, ordering, repeats and coworkers from one instant. Five subscriptions could display a mix of two commits.

Swift evaluates one request in a SQLite snapshot. A [prepare-time authorizer](https://www.sqlite.org/c3ref/set_authorizer.html) records reads, including reads through views. Persistent revisions identify changed tables. [Data version](https://www.sqlite.org/pragma.html#pragma_data_version) on the observing connection detects commits made by another connection. Local commits also wake the observer. [Request tests](../native/swift/Tests/MofuSyncTests/RequestTests.swift) cover sharing, cancellation, dependency changes and external writes.

## Separate the right to act from the last value seen

The [bounded counter paper](https://arxiv.org/abs/1503.09052) distributes rights so replicas can enforce a numeric invariant locally. [Escrow](../packages/escrow/src/index.ts) uses a trusted actor to grant rights. A client spends a contiguous range from its own allocation. An authenticated installation, a request id and range validation each do different jobs. An installation id copied with an old backup cannot establish who still owns the rights. [Recovery](../website/content/docs/sdk/sqlite.mdx#recover-a-native-copy) preserves receipts for review. Two identical offline copies cannot coordinate irreversible actions.

[Peritext](https://www.inkandswitch.com/peritext/) explores formatting over stable character identities. [Moving elements in lists](https://martin.kleppmann.com/2020/04/27/papoc-list-move.html) explores how concurrent moves affect identity. Mofu's [sequence extensions](../packages/operations/src/index.ts) keep old insertion positions as anchors. A list item can change position without duplicating its identity. Formatting addresses Unicode scalar ranges from past insertions. [The concurrency test](../native/test/concurrent.ts) changes delivery order, repeats a push and loses a receipt. History still grows and needs application limits.

## Complete a sync in an ordinary HTTPS request sequence

Apple's [TN3135](https://developer.apple.com/documentation/Technotes/tn3135-low-level-networking-on-watchOS) explains restrictions on low-level networking on watchOS. Swift leaves socket support out of the watch build. Each SDK can fetch, push, request a page and retry using the [HTTP protocol](../website/content/docs/spec/(protocol)/http.md). Where available, a native realtime notification wakes the same pull. A widget can commit an edit and exit without acquiring any network credential.
